# SoFinance CoinGecko RWA MCP server

SoFinance Team MCP server for the Long Tail CoinGecko API Hackathon on Solana (AI Agents track).

Claude Code, Codex, Hermes, and Cursor drive it over stdio. It reads public Solana pool data, compares same-stock RWA venues, and runs **historical fee-data range optimization** around the US cash session. A concentrated position can **collect trading fees** only while price stays inside the range. **Fees not guaranteed.**

The server is non-custodial. It never asks for, stores, or signs with a private key. Each handoff is a SoFinance review link plus unsigned position parameters for the user's own wallet.

Same-stock means the pool pairs a ticker with its xStock: `SPCX/SPCXx`, `ANT/ANTx`, `NVDA/NVDAx`, `SPY/SPYx`, `TSLA/TSLAx`, or any other Solana pair that follows that suffix.

## Quickstart

```bash
npm install
npm test
npm run smoke
npm run mcp
```

No API key is required. Public GeckoTerminal Solana endpoints are the default. `npm run mcp` speaks MCP on stdin/stdout and writes logs to stderr. `npm run smoke` is a read-only live check of those public endpoints plus the range and handoff path. `npm test` stays offline and labels every synthetic row `fixture`.

After `npm run build`, the same process is `node dist/mcp/server.js`.

## Architecture

```mermaid
flowchart LR
  Host[Claude Code / Codex / Hermes / Cursor]
  MCP[stdio MCP server]
  Engine[Session clock / range optimizer / orderflow / handoff]
  Data[Market data client]
  API[GeckoTerminal or CoinGecko on-chain]
  Remote[SoFinance remote MCP]
  Link[Local wallet sign link]

  Host --> MCP
  MCP --> Engine
  Engine --> Data
  Data --> API
  MCP --> Remote
  Remote --> Link
```

| Path | Role |
| --- | --- |
| `src/data` | GeckoTerminal / CoinGecko client, TTL cache, retry, same-stock discovery |
| `src/engine` | NYSE session clock, historical fee-data range optimization, cross-DEX rank, handoff link |
| `src/mcp` | stdio MCP server: five CoinGecko tools plus the wallet lifecycle |
| `src/sofinance` | JSON-RPC client for the SoFinance remote MCP |
| `src/scripts/smoke.ts` | Live read-only GeckoTerminal check |
| `examples` | Copy-paste host configs |
| `tests` | Offline unit tests, including a banned-word scan |

## MCP tools

| Tool | What it returns |
| --- | --- |
| `list_rwa_stock_pools` | Same-stock Solana pools: price, spread versus parity, depth, 24h volume, fee tier, venue |
| `compare_dex_orderflow` | Raydium CLMM, Meteora DLMM, and Orca Whirlpool ranked by volume share, depth, and turnover |
| `optimize_lp_range` | Tight / Balanced / Wide coverage, relative fee capture efficiency, session-aware pick |
| `prepare_sofinance_handoff` | Unsigned parameters and `https://sofinancelab.xyz/app?...` |
| `get_us_market_session` | `regular`, `extended`, `overnight_closed`, or `weekend_closed` on the America/New_York clock |
| `list_wallet_positions` | On-chain positions and assets for a wallet public key |
| `inspect_position_health` | Range status, holding performance, and the current NYSE session |
| `quote_open_position` / `prepare_open_position` / `submit_open_position` | Quote, unsigned open, then submit the locally signed transaction |
| `quote_add_liquidity` / `prepare_add_liquidity` / `submit_add_liquidity` | Quote, unsigned add, then submit the locally signed transaction |
| `prepare_withdraw_or_close` / `submit_withdraw_or_close` | `percent` 1–99 reduces. `percent` 100 closes. Then submit the locally signed transaction |
| `check_tx_status` | Finality of a signature after the wallet broadcasts |

Session clock:

- Regular: Mon–Fri 09:30–16:00 America/New_York
- Extended: Mon–Fri 04:00–09:30 and 16:00–20:00
- Weekday overnight close: Mon–Fri 20:00–04:00
- Weekend close: Saturday and Sunday

Thursday 20:25 ET is `overnight_closed`. Saturday is `weekend_closed`.

Exchange holidays are not a separate session. A weekday follows the clock above. Candles are classified by their open time.

## Connect a host

Install dependencies once in this repo. Replace `/absolute/path/to/sofinance-coingecko-rwa-mcp` with the repo path on your machine. Public mode needs no key. To use a CoinGecko key, set `COINGECKO_API_TIER` to `demo` or `pro` and set `COINGECKO_API_KEY` in the same `env` block.

The server also reads a `.env` file from the process working directory and from the repo root, and it does not override variables the host already set.

Position reads and `check_tx_status` call `https://sofinancelab.xyz/api/mcp` with no token. Open, add, reduce, and close need `SOFINANCE_MCP_TOKEN`. Create that token at [sofinancelab.xyz/app/ai](https://sofinancelab.xyz/app/ai) by connecting a wallet and signing there. It lasts 24 hours. Put it in the host `env` block. This server never accepts a private key. Prepare tools return a sign link, an unsigned transaction, and a permit. The wallet signs locally, then a submit tool broadcasts that signed transaction.

### Claude Code

From the repo root:

```bash
claude mcp add --transport stdio --scope project sofinance-coingecko \
  --env COINGECKO_API_TIER=public \
  -- npx tsx "${PWD}/src/mcp/server.ts"
```

That writes `.mcp.json`. The same file, ready to commit or paste, is `examples/claude.mcp.json`:

```json
{
  "mcpServers": {
    "sofinance-coingecko": {
      "type": "stdio",
      "command": "npx",
      "args": ["tsx", "${CLAUDE_PROJECT_DIR:-.}/src/mcp/server.ts"],
      "env": {
        "COINGECKO_API_TIER": "public",
        "SOFINANCE_MCP_URL": "https://sofinancelab.xyz/api/mcp"
      }
    }
  }
}
```

Start `claude` in this repo and approve the project server. `${CLAUDE_PROJECT_DIR:-.}` is the project root Claude Code injects. User scope (`--scope user`) stores the server in `~/.claude.json` for every project; use an absolute script path there.

### Codex CLI

Add this table to `~/.codex/config.toml` (or to `.codex/config.toml` in a trusted project). The matching file is `examples/codex.config.toml`.

```toml
[mcp_servers.sofinance_coingecko]
command = "npx"
args = ["tsx", "/absolute/path/to/sofinance-coingecko-rwa-mcp/src/mcp/server.ts"]
cwd = "/absolute/path/to/sofinance-coingecko-rwa-mcp"
startup_timeout_sec = 20

[mcp_servers.sofinance_coingecko.env]
COINGECKO_API_TIER = "public"
SOFINANCE_MCP_URL = "https://sofinancelab.xyz/api/mcp"
# SOFINANCE_MCP_TOKEN = "paste-the-24h-token"
```

Or from the shell:

```bash
codex mcp add sofinance_coingecko \
  --env COINGECKO_API_TIER=public \
  -- npx tsx /absolute/path/to/sofinance-coingecko-rwa-mcp/src/mcp/server.ts
```

`codex mcp add` writes the user file. Open Codex in this repo and run `/mcp` to confirm the server is connected.

### Hermes Agent

Hermes reads `~/.hermes/config.yaml`. Paste the block from `examples/hermes.config.yaml`:

```yaml
mcp_servers:
  sofinance_coingecko:
    command: "npx"
    args: ["tsx", "/absolute/path/to/sofinance-coingecko-rwa-mcp/src/mcp/server.ts"]
    cwd: "/absolute/path/to/sofinance-coingecko-rwa-mcp"
    env:
      COINGECKO_API_TIER: "public"
      SOFINANCE_MCP_URL: "https://sofinancelab.xyz/api/mcp"
      # SOFINANCE_MCP_TOKEN: "${SOFINANCE_MCP_TOKEN}"
```

Or register it from the shell (`--args` must be last):

```bash
hermes mcp add sofinance_coingecko \
  --env COINGECKO_API_TIER=public \
  --command npx \
  --args tsx /absolute/path/to/sofinance-coingecko-rwa-mcp/src/mcp/server.ts
```

Start a new `hermes chat` session, or run `/reload mcp`, so the tools load.

### Cursor

Save this as `.cursor/mcp.json` in the project (also in `examples/cursor.mcp.json`). Cursor launches it with the workspace as the working directory.

```json
{
  "mcpServers": {
    "sofinance-coingecko": {
      "command": "npx",
      "args": ["tsx", "src/mcp/server.ts"],
      "env": {
        "COINGECKO_API_TIER": "public",
        "SOFINANCE_MCP_URL": "https://sofinancelab.xyz/api/mcp"
      }
    }
  }
}
```

Reload MCP servers in Cursor settings after saving the file.

## Lifecycle

Ask, then open, add, reduce, and close. Analysis uses CoinGecko and GeckoTerminal. Wallet state and transactions use the SoFinance remote MCP. Each prepare step stops at an unsigned transaction. Sign it in your own wallet, then pass the signed transaction back to the matching submit tool.

1. **Ask.** `get_us_market_session`, `list_rwa_stock_pools`, `compare_dex_orderflow`, and `optimize_lp_range` size a range. `list_wallet_positions` and `inspect_position_health` read the wallet. Health adds the NYSE session, including `overnight_closed` on a weekday night and `weekend_closed` on Saturday or Sunday.
2. **Open.** `quote_open_position`, then `prepare_open_position`. The result has a sign link, `unsignedTransaction`, and `permit`. `submit_open_position` takes the signed transaction plus that permit and summary.
3. **Add.** `quote_add_liquidity`, then `prepare_add_liquidity`, then `submit_add_liquidity` with the prepare fields unchanged.
4. **Reduce.** `prepare_withdraw_or_close` with `percent` from 1 to 99, then `submit_withdraw_or_close`.
5. **Close.** The same withdraw tools with `percent` 100. `check_tx_status` reads the signature afterward.

Fees not guaranteed.

### Prompts

Paste these into Claude Code, Codex, Hermes, or Cursor after the server is connected. Replace the wallet, pool, and mint with addresses from the earlier tool results.

Ask:

```text
What US session is active right now? List SPCX same-stock pools, compare Raydium CLMM, Meteora DLMM, and Orca Whirlpool, and optimize the LP range. Then list positions for wallet WALLET and inspect the health of position mint MINT.
```

Open:

```text
Quote opening a position in pool POOL for wallet WALLET with 10 USDC (inputKind token). Then prepare the unsigned open and give me the sign link, unsigned transaction, and permit. I will sign it locally.
```

Add:

```text
Quote adding 5 USDC to position mint MINT for wallet WALLET. Then prepare the unsigned add and stop so I can sign it locally.
```

Reduce:

```text
Prepare a 25 percent reduction of position mint MINT for wallet WALLET. Do not close it. Give me the sign link and unsigned transaction.
```

Close:

```text
Prepare a full close of position mint MINT for wallet WALLET with percent 100, receiving USDC. After I sign locally, submit the signed transaction, then check the signature status.
```

## Environment

| Variable | Meaning |
| --- | --- |
| `COINGECKO_API_TIER` | `public` (default), `demo`, or `pro` |
| `COINGECKO_API_KEY` | Sent as `x-cg-demo-api-key` or `x-cg-pro-api-key`. Ignored when the tier is `public`. If a key is set and the tier is omitted, the client uses Demo. |
| `COINGECKO_BASE_URL` | Optional host override |
| `SOFINANCE_MIN_INTERVAL_MS` | Minimum gap between CoinGecko calls. Default 400 on public, 150 on Demo/Pro |
| `SOFINANCE_MCP_URL` | SoFinance JSON-RPC endpoint. Default `https://sofinancelab.xyz/api/mcp` |
| `SOFINANCE_MCP_TOKEN` | Bearer token for open, add, reduce, and close. Omit it for position reads and `check_tx_status` |

Public calls use `https://api.geckoterminal.com/api/v2/networks/solana/...`. Demo uses `https://api.coingecko.com/api/v3/onchain`. Pro uses `https://pro-api.coingecko.com/api/v3/onchain`. Search, pool, and OHLCV paths match across those hosts.

The client caches search snapshots for 60 seconds and candles for 180 seconds, retries 429 and 5xx with backoff, and honors `Retry-After` up to 8 seconds. It does not invent prices when a call fails.

Copy `.env.example` to `.env` if you want local keys. The process environment wins over the file.

## Range score

Historical fee-data range optimization uses pair-price candles (`currency=token`), with USD volume attached when the candle endpoint provides it.

Presets are symmetric around parity when the traded median and the live pool price sit within 15 bps of 1. If the live price has moved off that cluster, the anchor follows the live price so the range is where the pool is trading now. Otherwise the anchor is the volume-weighted median.

| Preset | Full width |
| --- | --- |
| Tight | 0.30% (±0.15%) |
| Balanced | 1.00% (±0.50%) |
| Wide | 3.00% (±1.50%) |

```
concentration = widest candidate width / this width
in-range volume share = volume-weighted overlap of each candle with the range
fee capture = concentration × in-range volume share
session score = concentration × (0.55 × full-sample share + 0.45 × current-session share)
```

The leading score is the recommendation. That is an estimate of relative fee capture, not a promise. **Fees not guaranteed.**

## Orderflow

Pools for one same-stock root are ranked with:

```
score = 0.70 × 24h volume share + 0.20 × turnover vs the best turnover + 0.10 × depth share
```

Turnover is 24h volume / depth. When a snapshot publishes `pool_fee_percentage`, fee efficiency is volume × fee rate / depth. GeckoTerminal often omits that field; the rank then uses turnover and says so. The pool with the most 24h volume is treated as the observable footprint of Jupiter and Titan routed flow. The handoff prefers the leader among Raydium CLMM, Meteora DLMM, and Orca Whirlpool.

GeckoTerminal files Meteora DLMM pools under dex id `meteora` (DAMM is `meteora-damm-v2` and is not labeled DLMM). Orca whirlpool pools use dex id `orca`.

## Handoff link

```
https://sofinancelab.xyz/app?network=solana&pool=POOL&dex=raydium-clmm&symbol=SPCX&lower=0.99850000&upper=1.00150000&width_pct=0.3000&session=regular
```

The unsigned object repeats those fields plus the session rationale. Review it, then sign in your own wallet.

## Tests

```bash
npm test
npm run typecheck
npm run smoke
```

Unit tests cover the session clock (including summer time), range math, cross-DEX ranking, the handoff URL, tool handlers, the MCP transport, and a scan that rejects banned wording. Fixture rows are marked `dataSource: "fixture"` and are not live prints.

**Fees not guaranteed.**
