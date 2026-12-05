# Phantom wallet bridge

A small stdio MCP that sits between the SoFinance prepare tools and [Phantom](https://phantom.com). The host (Claude Code in the demo) only sees a short `preparedRef` and a plain-language preview. Base64 transactions stay on disk in `SOFINANCE_PREPARED_DIR`.

Sending is **off** unless `BRIDGE_ALLOW_SEND=1`. Leave that variable unset for any rehearsal. When it is on, Phantom still has to confirm each transaction: the first `send_transaction` call only requests that preview, and a second call with `confirm: true` is what broadcasts. Turn `BRIDGE_ALLOW_SEND` off again after the recording.

The pool allowlist cannot be left empty. It defaults to the demo SPCX pool `DUzBLHZ5RZdftPuWVijsvjupndogRM1adGJpsR7YTJro`, and a prepared transaction with no pool id is refused. `BRIDGE_MAX_USD` is at most 13 and `BRIDGE_MAX_TX` is at most 8. A non-finite value stops the process. The cumulative count is an in-memory ledger that always persists to `ledger.json` next to this file, or to `BRIDGE_LEDGER`. If that file cannot be read or written, nothing is sent. Position NFT keys stay in process memory and are wiped after signing. They are not written to disk.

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
BRIDGE_PHANTOM_BIN="$PWD/node_modules/.bin/phantom-mcp" \
node wallet-bridge-mcp.mjs
```

The ledger file is created on first use. Do not commit `ledger.json`, `.prepared/`, or any token.

## Tools

| Tool | Role |
| --- | --- |
| `create_position_mint` | Makes a fresh in-memory keypair for the Raydium position NFT (it holds no funds and is not written to disk) |
| `review_transaction` | Decodes the prepared transaction, runs safety checks, simulates with Phantom, and only then signs the position NFT |
| `send_transaction` | Asks Phantom to confirm a reviewed preview, then sends on a second call with `confirm: true`. Refuses unless `BRIDGE_ALLOW_SEND=1` and the ledger can be read and written |
| `wallet_overview` | Lists balances and positions for `BRIDGE_WALLET` |
