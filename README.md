<p align="center">
  <img src="docs/assets/navbar-mark-squircle-cream.svg" alt="SoFinance" width="72" height="72" />
</p>

# SoFinance CoinGecko RWA MCP server

The SoFinance team built this MCP server for the Long Tail CoinGecko API Hackathon on Solana (AI Agents track). An agent reads public GeckoTerminal pool data, compares same-stock RWA venues, and runs **historical fee-data range optimization** around the US cash session. It then prepares an unsigned USDC-in, USDC-out Raydium CLMM position for the person's own wallet. A concentrated position can **collect trading fees** only while price stays inside the range. When the server ranks pools it reports **Est. fee APR X% (based on past data, not guaranteed)** once, next to that figure. Demo: [1:40 demo video on X](https://x.com/SoFinancelab/status/2129122200431317179).

Live app: [https://sofinancelab.xyz](https://sofinancelab.xyz) · Glama MCP Directory: [SoFinance on Glama](https://glama.ai/mcp/connectors/xyz.sofinancelab/sofinance) (browse tools, check quality score, or test online with [MCP Inspector](https://glama.ai/mcp/inspector))

## Demo video

[1:40 demo video on X](https://x.com/SoFinancelab/status/2129122200431317179)

The 1:40 demo was recorded with the earlier bridge flow (one approval for the session); the current bridge requires a per-transaction Phantom confirmation step.

The submitted recording is a real Claude Code session: USDC in, a Raydium CLMM SPCX/SPCXx position, a small add, a 50% reduce, a close back to USDC, and a short summary. Length is under three minutes.

## SoFinance web app

The SoFinance team publishes the live app at [sofinancelab.xyz](https://sofinancelab.xyz). These frames are the public site, with no wallet connected.

![SoFinance home page](docs/assets/web-home.png)

The home page introduces same-stock pools and a fee estimate from recent trading.

![SoFinance pool list](docs/assets/web-pools.png)

The pool list shows live venues with depth, 24h volume, and fee tier.

![NVDAx / NVDA pool on SoFinance](docs/assets/web-pool-nvda.png)

The NVDAx / NVDA pool page shows GeckoTerminal figures for TVL and volume, and the footer line "On-chain data provided by GeckoTerminal".

## Architecture

```mermaid
flowchart LR
  Claude[Claude Code] --> MCP["SoFinance MCP\nunsigned txs, CoinGecko/GeckoTerminal data"]
  MCP --> Guard[Wallet bridge guard]
  Guard --> Phantom[Phantom signing]
  Phantom --> Solana[Solana]
```

Claude Code, Codex, Hermes, and Cursor all speak to the same stdio server. The server never holds a wallet private key. Unsigned transactions stay local until Phantom, or another wallet the person controls, signs them.

| Path | Role |
| --- | --- |
| `src/data` | GeckoTerminal / CoinGecko client, TTL cache, retry, same-stock discovery |
| `src/engine` | NYSE session clock, historical fee-data range optimization, cross-DEX rank, handoff link |
| `src/mcp` | stdio MCP server: market tools, wallet lifecycle, and concise presentation |
| `src/sofinance` | JSON-RPC client for the SoFinance remote MCP |
| `examples/wallet-bridge` | Optional Phantom review-and-send bridge (sending off by default) |
| `examples/claude-code` | Sanitized Claude Code stage: `CLAUDE.md`, output style, host config |

## Quickstart

Requires Node.js 20 or newer. Public GeckoTerminal reads need no API key.

```bash
git clone https://github.com/sofinancelab/sofinance-coingecko-mcp.git
cd sofinance-coingecko-mcp
npm install
cp .env.example .env
npm test
npm run mcp
```

`npm run mcp` speaks MCP on stdin/stdout and writes logs to stderr. Stop it with Ctrl-C. To attach Claude Code from the repo root:

```bash
claude mcp add --transport stdio --scope project sofinance-coingecko \
  --env COINGECKO_API_TIER=public \
  --env SOFINANCE_OUTPUT=concise \
  -- npx tsx "${PWD}/src/mcp/server.ts"
```

`prepare_open_position` and `prepare_add_liquidity` take `inputMint` as a mint address. Use the USDC mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`.

## Setup

```bash
npm install
cp .env.example .env
npm test
npm run smoke
npm run mcp
```

`npm test` stays offline and labels every synthetic row `fixture`. `npm run smoke` is a read-only live check of the public GeckoTerminal endpoints plus the range and handoff path. After `npm run build`, the same process is `node dist/mcp/server.js`.

The demo uses `SOFINANCE_OUTPUT=concise`. Tool results are short plain-language cards instead of JSON. Unsigned transactions are parked as a `preparedRef` under `SOFINANCE_PREPARED_DIR`.

A sanitized copy of the Claude Code project from the video is in [`examples/claude-code`](examples/claude-code). The Phantom wallet bridge is in [`examples/wallet-bridge`](examples/wallet-bridge). Sending stays **off** unless you set `BRIDGE_ALLOW_SEND=1`. Leave that variable unset for any rehearsal, and remove it again after a live session.

Ready-to-paste host files live in `examples/`: `claude.mcp.json`, `cursor.mcp.json`, `codex.config.toml`, and `hermes.config.yaml`. The server also reads a `.env` file from the working directory and the repo root, and it does not override variables the host already set.

Position reads and `check_tx_status` call `https://sofinancelab.xyz/api/mcp` with no token. Open, add, reduce, and close need `SOFINANCE_MCP_TOKEN`. Create that token at [sofinancelab.xyz/app/ai](https://sofinancelab.xyz/app/ai) by connecting a wallet and signing there. It lasts 24 hours. This server never accepts a private key.

## .env.example

Copy [`.env.example`](.env.example) to `.env`. Every variable is listed there. Never commit `.env` or a real token.

| Variable | Purpose |
| --- | --- |
| `COINGECKO_API_TIER`, `COINGECKO_API_KEY` | Optional. Public GeckoTerminal works with the tier left at `public` and the key empty. |
| `SOFINANCE_MCP_URL`, `SOFINANCE_MCP_TOKEN` | Remote SoFinance MCP. Reads work with no token. Prepares need a 24-hour token. |
| `SOFINANCE_OUTPUT`, `SOFINANCE_PREPARED_DIR` | `concise` for the demo cards. Prepared unsigned transactions are stored only under this directory. |
| `BRIDGE_ALLOW_SEND` | Unset or anything other than `1` keeps sending off. |
| `BRIDGE_MAX_USD`, `BRIDGE_MAX_TX` | Ceilings of 13 dollars and 8 transactions. Higher values are clamped. A non-finite value stops the process. |
| `BRIDGE_LEDGER` | Optional path. The default is `examples/wallet-bridge/ledger.json`. Sends stop if this file cannot be read or written. |
| `BRIDGE_ALLOWED_POOLS` | Optional. Empty stays on the demo SPCX pool. |
| `BRIDGE_WALLET`, `BRIDGE_PHANTOM_BIN` | Public key and Phantom MCP binary for the optional bridge. Not a private key. |

Position NFT keys are not an environment variable. The bridge keeps them in process memory and wipes them after signing.

## How CoinGecko API is used

CoinGecko data is the market layer the agent reads before it does anything with a wallet.

- `list_rwa_stock_pools` and `compare_dex_orderflow` pull Solana same-stock pool snapshots from GeckoTerminal (on-chain data via the CoinGecko API): price, depth, 24h volume, fee tier, and venue. The agent uses those figures to say which pool is best to provide liquidity in right now.
- Est. fee APR is 24h fees paid to LPs divided by pool depth, annualized. The concise view writes **Est. fee APR X% (based on past data, not guaranteed)** once, next to the top pool.
- `optimize_lp_range` uses GeckoTerminal OHLCV candles and 24h volume to score Tight, Balanced, and Wide coverage around the current US cash session (**historical fee-data range optimization**).
- Every pool or range reply in concise mode ends with `Source: GeckoTerminal · Powered by CoinGecko API`, next to the data, following the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide).

Public, keyless GeckoTerminal endpoints are the default. A demo or pro key is optional and is never required to try the server.

## How Solana is used

- All pools, candles, and fee tiers in this server are Solana on-chain markets (Raydium CLMM, Meteora DLMM, Orca Whirlpool, and similar venues).
- Open, add, reduce, and close prepare **unsigned** Solana transactions for a Raydium CLMM position. The person signs in their own wallet (Phantom in the demo) and can submit through this server or the [SoFinance app](https://sofinancelab.xyz).
- The optional wallet bridge reviews a prepared transaction against the Solana account, simulates it with Phantom, and will send only when `BRIDGE_ALLOW_SEND=1`, the guards pass (mandatory pool allowlist, a $13 / 8-transaction ledger, a clean simulation), and a second call passes `confirm: true`. That flag is a parameter the agent can set. This repo cannot verify that a person pressed confirm. The human gate is whether Phantom itself prompts.
- USDC in and USDC out: opens and adds spend USDC; a reduce or close can return USDC, including a second Jupiter swap step when the withdraw cannot fit in one transaction.
- The server never holds the person's private key.

## What was built since Dec 1

This repository already had the CoinGecko/GeckoTerminal pool tools, the session clock, and historical fee-data range optimization. The feature built from 1 December 2026, and shown in the demo, is a **concise, USDC-in/USDC-out agent path** that can actually open, add to, reduce, and close a Solana LP position:

- `SOFINANCE_OUTPUT=concise` turns tool results into short person-facing cards, with unsigned transactions parked by reference.
- Pool ranking answers "which pool is best to provide liquidity in right now" with depth, 24h volume, and a single Est. fee APR disclaimer.
- A Phantom wallet bridge reviews and (only when enabled) sends the prepared transaction, so the host never prints a raw transaction.
- Opens and adds take USDC (`inputMint` set to the USDC mint). Reduce and close can return USDC, including a two-step withdraw-then-swap when needed.
- Safety for a live demo: sending defaults off. The pool allowlist, the $13 cap, and the 8-transaction cap cannot be turned off. The second send call passes `confirm: true`, which the agent itself can set. Turn `BRIDGE_ALLOW_SEND` off again after recording.

## Screenshots

From the recorded Claude Code session (the same session as the demo video). On-chain data in these frames is attributed to GeckoTerminal, powered by CoinGecko API.

![Best pool to provide liquidity, with Est. fee APR and the CoinGecko attribution line](docs/images/01-best-pool.png)

![Open-position preview: 9 USDC in, range, estimated cost, Phantom simulation passed](docs/images/02-open-preview.png)

![Position health after the add: in range, value, and the weekend session](docs/images/03-position-health.png)

![Close and a short USDC summary of the session](docs/images/04-summary.png)

## Security model

The SoFinance MCP server does not custody funds. It never asks for, stores, or signs with the person's wallet private key. Prepares stop at an unsigned transaction. The wallet bridge is a separate local process for the demo. Sending is off unless `BRIDGE_ALLOW_SEND=1`. These are the bounds that process enforces, and the limits that remain:

- **Memory-only mint key.** `create_position_mint` keeps the Raydium position NFT secret in the bridge process. Nothing writes it to disk. The USD and mint guard runs on the Phantom simulation first. Only if that guard passes does the bridge sign, then it wipes the bytes. The key is not a wallet key, and it holds no funds. A memory dump of the live process, before the wipe, can still read it. Restarting the process drops it, so the mint must be created again.
- **Mandatory ledger.** The $13 and 8-transaction totals live in process memory and are written to `ledger.json` (or `BRIDGE_LEDGER`). Unsetting the path does not zero the totals. If the file cannot be read or written, the bridge refuses the send. Deleting the file and starting a new process begins again at zero. This is a local demo cap, not an on-chain policy.
- **Clamped caps.** `BRIDGE_MAX_USD` is `min(parsed, 13)` and `BRIDGE_MAX_TX` is `min(parsed, 8)`. A blank value uses those ceilings. A lower finite value is kept. `NaN` or `Infinity` stops the process at startup. The caps cannot be raised by environment variables.
- **Mint allowlist.** USDC, SPCX, SPCXx, and SOL are accepted only at their mint addresses and their on-chain decimals. A token that copies the SPCX symbol and uses another mint is refused. Wrong, negative, or overflowing amounts are refused.
- **Pool allowlist.** A pool id is required. An empty `BRIDGE_ALLOWED_POOLS` stays on the demo SPCX pool `DUzBLHZ5RZdftPuWVijsvjupndogRM1adGJpsR7YTJro`. A missing pool id is not parked, including a pending add. A non-empty value replaces that default list. It does not add pools on top of it.
- **Guard before signing.** Review checks the signer set, the program set, the pool, and the simulation. The position NFT key is used only after those checks pass.
- **Demo-only risk.** `BRIDGE_ALLOW_SEND=1` arms sending for as long as that process stays up. The first `send_transaction` call omits Phantom's `confirmed` flag and must come back `pending_confirmation`. On the second call, `confirm: true` is a parameter the agent itself can pass. This repo cannot verify that a person actually pressed confirm. The real per-transaction human gate is whether Phantom itself prompts. Turn the variable off after the recording. The bridge is a live-demo aid for this video, not a general wallet.

## Tools

| Tool | What it returns |
| --- | --- |
| `list_rwa_stock_pools` | Same-stock Solana pools: price, spread versus parity, depth, 24h volume, fee tier, venue |
| `compare_dex_orderflow` | Raydium CLMM, Meteora DLMM, and Orca Whirlpool ranked by volume share, depth, and turnover |
| `optimize_lp_range` | Tight / Balanced / Wide coverage and a session-aware pick |
| `prepare_sofinance_handoff` | Unsigned parameters and `https://sofinancelab.xyz/app?...` |
| `get_us_market_session` | `regular`, `extended`, `overnight_closed`, or `weekend_closed` on the America/New_York clock |
| `list_wallet_positions` | On-chain positions and assets for a wallet public key |
| `inspect_position_health` | Range status and the current NYSE session |
| `quote_open_position` / `prepare_open_position` / `submit_open_position` | Quote, unsigned open, then submit the locally signed transaction |
| `quote_add_liquidity` / `prepare_add_liquidity` / `submit_add_liquidity` | Quote, unsigned add, then submit the locally signed transaction |
| `prepare_withdraw_or_close` / `submit_withdraw_or_close` | `percent` 1–99 reduces. `percent` 100 closes. Then submit the locally signed transaction |
| `check_tx_status` | Finality of a signature after the wallet broadcasts |
| `create_position_mint`, `review_transaction`, `send_transaction`, `wallet_overview` | Wallet bridge. Sending stays off unless `BRIDGE_ALLOW_SEND=1`. The second call passes `confirm: true`, which the agent itself can set. |

Session clock: regular Mon–Fri 09:30–16:00 America/New_York, extended 04:00–09:30 and 16:00–20:00, weekday overnight close 20:00–04:00, weekend close Saturday and Sunday. Thursday 20:25 ET is `overnight_closed`. Saturday is `weekend_closed`. Exchange holidays are not a separate session.

Same-stock means the pool pairs a ticker with its xStock: `SPCX/SPCXx`, `ANT/ANTx`, `NVDA/NVDAx`, `SPY/SPYx`, `TSLA/TSLAx`, or any other Solana pair that follows that suffix.

Ask, then open, add, reduce, and close. `get_us_market_session`, `list_rwa_stock_pools`, `compare_dex_orderflow`, and `optimize_lp_range` size a range. Open and add use the USDC mint. Reduce uses `prepare_withdraw_or_close` with `percent` from 1 to 99. Close uses `percent` 100.

## Attribution

On-chain pool, volume, depth, and candle data displayed by this server comes from GeckoTerminal, via the CoinGecko API. Concise replies place this line next to that data:

Source: GeckoTerminal · Powered by CoinGecko API

That wording follows the official [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide) for on-chain data. The same credit appears in the demo video footer.

## Development

```bash
npm test
npm run typecheck
npm run smoke
```

Unit tests cover the session clock (including summer time), range math, cross-DEX ranking, the handoff URL, tool handlers, the MCP transport, concise presentation, the wallet-bridge guards, and a scan that rejects banned wording. Fixture rows are marked `dataSource: "fixture"` and are not live prints.

## License

[MIT](LICENSE)
