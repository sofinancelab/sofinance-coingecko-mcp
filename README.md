# SoFinance CoinGecko RWA LP desk

SoFinance Team desk for the Long Tail CoinGecko API Hackathon on Solana (AI Agents track).

It reads public Solana pool data, compares same-stock RWA venues, and runs **historical fee-data range optimization** around the US cash session. A concentrated position can **collect trading fees** only while price stays inside the range. **Fees not guaranteed.**

The server is non-custodial. It never asks for, stores, or signs with a private key. It returns a SoFinance review link plus unsigned position parameters for the user's own wallet.

Same-stock means the pool pairs a ticker with its xStock: `SPCX/SPCXx`, `ANT/ANTx`, `NVDA/NVDAx`, `SPY/SPYx`, `TSLA/TSLAx`, or any other Solana pair that follows that suffix.

## Quickstart

```bash
npm install
npm test
npm run smoke
npm run web
npm run demo -- Optimize SPCX same-stock LP range right now
npm run mcp
```

The web desk listens on [http://127.0.0.1:47821](http://127.0.0.1:47821). No API key is required. Public GeckoTerminal Solana endpoints are the default.

`npm run smoke` is a read-only live check against those public endpoints. `npm test` stays offline and labels every synthetic row `fixture`.

## Architecture

```mermaid
flowchart LR
  subgraph desk [Desk]
    Web[Web UI]
    CLI[CLI demo]
  end
  Agent[Built-in planner or optional LLM]
  MCP[MCP tools]
  Engine[Session clock / range optimizer / orderflow / handoff]
  Data[Market data client]
  API[GeckoTerminal or CoinGecko on-chain]
  Link[sofinancelab.xyz review link]

  Web --> Agent
  CLI --> Agent
  Agent --> MCP
  MCP --> Engine
  Engine --> Data
  Data --> API
  Engine --> Link
```

| Path | Role |
| --- | --- |
| `src/data` | GeckoTerminal / CoinGecko client, TTL cache, retry, same-stock discovery |
| `src/engine` | NYSE session clock, historical fee-data range optimization, cross-DEX rank, handoff link |
| `src/mcp` | stdio MCP server and tool handlers |
| `src/demo` | Built-in planner, optional model tool-calling, CLI, web desk |
| `tests` | Offline unit tests, including a banned-word scan |

## MCP tools

| Tool | What it returns |
| --- | --- |
| `list_rwa_stock_pools` | Same-stock Solana pools: price, spread versus parity, depth, 24h volume, fee tier, venue |
| `compare_dex_orderflow` | Raydium CLMM, Meteora DLMM, and Orca Whirlpool ranked by volume share, depth, and turnover |
| `optimize_lp_range` | Tight / Balanced / Wide coverage, relative fee capture efficiency, session-aware pick |
| `prepare_sofinance_handoff` | Unsigned parameters and `https://sofinancelab.xyz/app?...` |
| `get_us_market_session` | `regular`, `extended`, or `weekend_closed` on the America/New_York clock |

Session clock:

- Regular: Mon–Fri 09:30–16:00 America/New_York
- Extended: Mon–Fri 04:00–09:30 and 16:00–20:00
- Weekend and overnight close: weekends, and weekdays 20:00–04:00

Exchange holidays are not a separate session. A weekday follows the clock above. Candles are classified by their open time.

### Claude Desktop / Cursor

```json
{
  "mcpServers": {
    "sofinance-rwa": {
      "command": "npx",
      "args": ["tsx", "src/mcp/server.ts"],
      "cwd": "/absolute/path/to/this/repo",
      "env": {
        "COINGECKO_API_TIER": "public"
      }
    }
  }
}
```

After `npm run build`, the same server is `node dist/mcp/server.js`. Logs go to stderr so the stdio channel stays clean.

## Environment

| Variable | Meaning |
| --- | --- |
| `COINGECKO_API_TIER` | `public` (default), `demo`, or `pro` |
| `COINGECKO_API_KEY` | Sent as `x-cg-demo-api-key` or `x-cg-pro-api-key`. Ignored when tier is `public`. If a key is set and the tier is omitted, the client uses Demo. |
| `COINGECKO_BASE_URL` | Optional host override |
| `SOFINANCE_MIN_INTERVAL_MS` | Minimum gap between upstream calls. Default 400 on public, 150 on Demo/Pro |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | Optional. Enables model tool-calling in the desk. With neither key, the built-in planner runs the same tools |
| `LLM_PROVIDER` | `openai`, `anthropic`, or `builtin` |
| `PORT` | Web desk port. Default `47821` |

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

## Desk demo

`npm run web` serves one page. Preset prompts:

- Optimize NVDA same-stock LP range right now
- Compare Raydium vs Meteora vs Orca for SPY
- List TSLA same-stock pools and prepare a SoFinance handoff
- Optimize SPCX same-stock range for the current session
- What US market session is active right now?

`npm run demo` is the same planner in the terminal. Pass a prompt to run once:

```bash
npm run demo -- Compare Raydium vs Meteora vs Orca for SPCX
```

If `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` is present, the desk uses that model for tool calls. A failed model request falls back to the built-in planner so the tools still run. Set `LLM_PROVIDER=builtin` to force the planner.

## Tests

```bash
npm test
npm run typecheck
npm run smoke
```

Unit tests cover the session clock (including summer time), range math, cross-DEX ranking, the handoff URL, tool handlers, the built-in planner, the MCP transport, and a scan that rejects banned wording. Fixture rows are marked `dataSource: "fixture"` and are not live prints.

**Fees not guaranteed.**
