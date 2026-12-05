# Claude Code stage example

This is a sanitized copy of the Claude Code project used in the hackathon demo video. It is not a live wallet and it contains no tokens, keys, or session files.

1. Copy `CLAUDE.md` to the root of a working directory where you will run `claude`.
2. Copy `.claude/output-styles/sofinance.md` into that project's `.claude/output-styles/`.
3. Copy `mcp.json.example` to `.mcp.json` in that project, then fill in `YOUR_SOLANA_WALLET_PUBKEY` and, if you need prepare/submit tools, `SOFINANCE_MCP_TOKEN` from [sofinancelab.xyz/app/ai](https://sofinancelab.xyz/app/ai). Never commit the token.
4. Install the wallet bridge (`cd examples/wallet-bridge && npm install`).
5. Leave `BRIDGE_ALLOW_SEND` **unset**. Sending stays off until you explicitly set `BRIDGE_ALLOW_SEND=1` for a reviewed live session, then remove it again. Do not set a mint-key directory: the position NFT key stays in the bridge process and is wiped after signing. The bridge writes `examples/wallet-bridge/ledger.json` (or `BRIDGE_LEDGER`) and refuses to send if that file cannot be read or written. `BRIDGE_MAX_USD` cannot go above 13 and `BRIDGE_MAX_TX` cannot go above 8. Each send asks Phantom for its own confirmation; the first call does not broadcast.

The SoFinance server should run with `SOFINANCE_OUTPUT=concise` so replies match the video: short cards, a single Est. fee APR disclaimer, and USDC in and out.

`prepare_add_liquidity` and `prepare_open_position` take `inputMint` as a mint address. Use the USDC mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, not the symbol `USDC`.
