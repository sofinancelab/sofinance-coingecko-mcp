# Phantom wallet bridge

A small stdio MCP that sits between the SoFinance prepare tools and [Phantom](https://phantom.com). The host (Claude Code in the demo) only sees a short `preparedRef` and a plain-language preview. Base64 transactions stay on disk in `SOFINANCE_PREPARED_DIR`.

Sending is **off** unless `BRIDGE_ALLOW_SEND=1`. Leave that variable unset for any rehearsal. The demo video used a one-session allow with a pool allow list, a USD cap, a transaction count cap, and a passing simulation; those guards live in `wallet-bridge-mcp.mjs`.

## Setup

```bash
cd examples/wallet-bridge
npm install
```

Install the Phantom MCP binary as well (`@phantom/mcp-server`) and point `BRIDGE_PHANTOM_BIN` at it. Put your Solana account public key in `BRIDGE_WALLET`. The bridge never accepts a private key for that wallet; Phantom signs.

See `examples/claude-code/mcp.json.example` for a complete host config. A short local run with sending left off:

```bash
BRIDGE_WALLET=YourSolanaPubkey \
SOFINANCE_PREPARED_DIR="$PWD/.prepared" \
BRIDGE_MINT_KEYS="$PWD/position-mint-keys" \
BRIDGE_PHANTOM_BIN="$PWD/node_modules/.bin/phantom-mcp" \
node wallet-bridge-mcp.mjs
```

Do not commit `position-mint-keys/`, `ledger.json`, `.prepared/`, or any token.

## Tools

| Tool | Role |
| --- | --- |
| `create_position_mint` | Makes a fresh keypair for the Raydium position NFT (it holds no funds) |
| `review_transaction` | Decodes the prepared transaction, runs safety checks, and simulates with Phantom |
| `send_transaction` | Signs and sends a reviewed preview. Refuses unless `BRIDGE_ALLOW_SEND=1` |
| `wallet_overview` | Lists balances and positions for `BRIDGE_WALLET` |
