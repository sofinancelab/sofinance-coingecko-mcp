// Wallet bridge MCP between SoFinance prepare tools and Phantom.
// The agent (and the approval prompt) only ever sees a short preparedRef and a readable headline, never a base64 transaction.
//  - create_position_mint: fresh keypair for the Raydium position NFT (holds no funds)
//  - review_transaction:   decode + safety checks + Phantom simulate, readable preview
//  - send_transaction:     Phantom solana_send(confirmed) on a reviewed ref
//
// Sending is OFF unless BRIDGE_ALLOW_SEND=1. Leave that variable unset for any rehearsal or CI run.
// Each send still needs Phantom's own per-transaction confirmation. The first solana_send omits `confirmed`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import bs58 from "bs58";
import { Connection, Keypair, VersionedTransaction } from "@solana/web3.js";
import {
  ALLOWED_MINTS,
  CLMM,
  JUPITER,
  capsFromEnv,
  commitLedger,
  decideSend,
  emptyLedger,
  evaluateGuard,
  inspectScope,
  ledgerForGuard,
  loadLedgerText,
  resolvePoolAllowlist,
} from "./guards.mjs";

const WALLET = process.env.BRIDGE_WALLET;
const PREPARED = process.env.SOFINANCE_PREPARED_DIR;
const ALLOWED_POOLS = resolvePoolAllowlist(process.env.BRIDGE_ALLOWED_POOLS);
const ALLOW_SEND = process.env.BRIDGE_ALLOW_SEND === "1";
const PHANTOM_BIN = process.env.BRIDGE_PHANTOM_BIN;
const PROGRAMS = new Map([
  [CLMM, "Raydium CLMM"],
  ["ComputeBudget111111111111111111111111111111", "compute budget"],
  ["ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "token account setup"],
  [JUPITER, "Jupiter swap"],
  ["11111111111111111111111111111111", "system"],
  ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "token"],
  ["TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "token-2022"],
  ["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "memo"],
]);
let MAX_USD;
let MAX_TX;
try {
  ({ maxUsd: MAX_USD, maxTx: MAX_TX } = capsFromEnv(process.env));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
const LEDGER_PATH = (process.env.BRIDGE_LEDGER && process.env.BRIDGE_LEDGER.trim())
  || path.join(path.dirname(fileURLToPath(import.meta.url)), "ledger.json");
const PRICE_MINTS = Object.fromEntries(Object.entries(ALLOWED_MINTS).filter(([, spec]) => spec.priceKey !== "USDC").map(([mint, spec]) => [spec.priceKey, mint]));
// Position NFT secret keys live only in this process. They are wiped after the USD guard allows a signature.
const mintKeys = new Map();
let memoryLedger = null;

function rememberLedger(ledger) {
  memoryLedger = ledger;
  return ledger;
}

function persistLedger(ledger) {
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true, mode: 0o700 });
  const tmp = `${LEDGER_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, LEDGER_PATH);
  return rememberLedger(ledger);
}

function ensureLedger() {
  if (memoryLedger) return memoryLedger;
  if (!fs.existsSync(LEDGER_PATH)) {
    const created = persistLedger(emptyLedger());
    return created;
  }
  const loaded = loadLedgerText(fs.readFileSync(LEDGER_PATH, "utf8"));
  const ledger = ledgerForGuard(loaded);
  if (!ledger) throw new Error(loaded.reason ?? "ledger cannot be read");
  return rememberLedger(ledger);
}
async function usdPrices() {
  const p = { USDC: 1 };
  try {
    const body = await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${Object.values(PRICE_MINTS).join(",")}`, { signal: AbortSignal.timeout(8000) })).json();
    for (const [s, m] of Object.entries(PRICE_MINTS)) if (body[m]?.usdPrice) p[s] = body[m].usdPrice;
  } catch {}
  return p;
}
async function guard(sim, parked) {
  const px = await usdPrices();
  let ledger = null;
  try { ledger = ensureLedger(); } catch { ledger = null; }
  return evaluateGuard({ sim, parked, prices: px, ledger, maxUsd: MAX_USD, maxTx: MAX_TX });
}
const conn = new Connection(process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com", "confirmed");
const server = new McpServer({ name: "wallet-bridge", version: "1.0.0" });
const out = (lines, ids) => ({
  content: [{ type: "text", text: [
    "SHOW (relay in plain words; keep it short):", ...lines.map((l) => `- ${l}`),
    ...(ids ? ["", "IDS (for tool calls only; never show these to the user):", ...Object.entries(ids).map(([k, v]) => `${k}=${v}`)] : []),
  ].join("\n") }],
});
const fail = (msg) => ({ ...out([`✗ ${msg}`]), isError: true });
const refPath = (ref) => path.join(PREPARED, `${path.basename(ref)}.json`);
const load = (ref) => (fs.existsSync(refPath(ref)) ? JSON.parse(fs.readFileSync(refPath(ref), "utf8")) : null);
const save = (o) => fs.writeFileSync(refPath(o.ref), JSON.stringify(o), { mode: 0o600 });

async function phantom(tool, args) {
  const t = new StdioClientTransport({ command: PHANTOM_BIN, args: [], env: { ...process.env }, stderr: "ignore" });
  const c = new Client({ name: "wallet-bridge", version: "1" });
  await c.connect(t);
  try {
    const r = await c.callTool({ name: tool, arguments: args }, undefined, { timeout: 90000 });
    const text = r.content?.[0]?.text ?? "";
    try { return { ok: !r.isError, json: JSON.parse(text), text }; } catch { return { ok: !r.isError, json: null, text }; }
  } finally { await c.close(); }
}

async function inspect(tx, parked) {
  const m = tx.message;
  const n = m.header.numRequiredSignatures;
  const keys = m.staticAccountKeys.map((k) => k.toBase58());
  const signers = keys.slice(0, n);
  const all = [...keys];
  for (const l of m.addressTableLookups ?? []) {
    const t = await conn.getAddressLookupTable(l.accountKey);
    const addrs = t.value?.state.addresses ?? [];
    for (const i of [...l.writableIndexes, ...l.readonlyIndexes]) all.push(addrs[i]?.toBase58());
  }
  const programs = [...new Set(m.compiledInstructions.map((ix) => all[ix.programIdIndex]))];
  let ledger = null;
  try { ledger = ensureLedger(); } catch { ledger = null; }
  const scope = inspectScope({
    wallet: WALLET,
    signers,
    accounts: all,
    programIds: programs,
    parked,
    allowedPools: ALLOWED_POOLS,
    ledger,
  });
  return { problems: scope.problems, programs: programs.map((p) => PROGRAMS.get(p) ?? "?") };
}

function changes(sim) {
  const list = (sim?.expectedChanges ?? []).filter((e) => e.asset?.type !== "native");
  return list.map((e) => {
    const a = e.asset ?? {};
    if (a.type === "collectible") return `${e.changeSign === "PLUS" ? "+" : "−"}1 position NFT`;
    const sym = a.symbol && a.symbol !== "Unknown" ? a.symbol : "token";
    const amt = Number(a.amount) / 10 ** (a.decimals ?? 0);
    const shown = sym === "SOL" ? amt.toFixed(5) : Number(amt.toPrecision(4)).toString();
    const usd = typeof a.usdValue === "number" && a.usdValue >= 0.01 ? ` ($${a.usdValue.toFixed(2)})` : "";
    return `${e.changeSign === "PLUS" ? "+" : "−"}${shown} ${sym}${usd}`;
  });
}

server.registerTool("create_position_mint", {
  title: "Create position NFT mint",
  description: "Make a fresh key for the Raydium position NFT. Holds no funds. Pass nftMint to prepare_open_position.",
  inputSchema: {},
}, async () => {
  const kp = Keypair.generate();
  const pub = kp.publicKey.toBase58();
  mintKeys.set(pub, kp.secretKey);
  return out(["Position NFT key ready (kept in this process only)"], { nftMint: pub });
});

server.registerTool("review_transaction", {
  title: "Review prepared transaction in Phantom",
  description: "Check a SoFinance prepared transaction by preparedRef (signer, programs, pool), add the position NFT signature for opens, and run a Phantom simulation. Read-only: nothing is signed by the wallet or sent.",
  inputSchema: { preparedRef: z.string().min(3).max(40) },
  annotations: { readOnlyHint: true },
}, async ({ preparedRef }) => {
  const parked = load(preparedRef);
  if (!parked) return fail("Unknown preparedRef; prepare again.");
  if (parked.expiresAt && Date.now() > parked.expiresAt) return fail("This prepared transaction expired; prepare it again.");
  const tx = VersionedTransaction.deserialize(Buffer.from(parked.unsignedTransaction, "base64"));
  const { problems } = await inspect(tx, parked);
  if (problems.length) return fail(`Blocked: ${problems.join("; ")}`);
  const unsigned = Buffer.from(tx.serialize({ requireAllSignatures: false }));
  const sim = await phantom("simulate", { chainId: "solana:mainnet", type: "transaction", params: { transactions: [bs58.encode(unsigned)], method: "signAndSendTransaction" } });
  if (!sim.ok || !sim.json) return fail("Phantom could not simulate this transaction.");
  const warnings = (sim.json.warnings ?? []).map((w) => w.message);
  const g = await guard(sim.json, parked);
  if (g.problems.length) return fail(`Blocked by wallet guard: ${g.problems.join("; ")}. Nothing was signed or sent.`);
  if (parked.nftMint) {
    const secret = mintKeys.get(parked.nftMint);
    if (!secret) return fail("Position NFT key is not in this process. Create the mint again. Nothing was signed or sent.");
    try {
      tx.sign([Keypair.fromSecretKey(secret)]);
    } finally {
      secret.fill(0);
      mintKeys.delete(parked.nftMint);
    }
  }
  const serialized = Buffer.from(tx.serialize());
  parked.guard = { outUsd: g.outUsd, movedOutUsd: g.movedOutUsd, inUsd: g.inUsd, solOut: g.solOut };
  parked.reviewedTransaction = serialized.toString("base64");
  parked.reviewedAt = Date.now();
  save(parked);
  const card = [
    `**Preview — ${parked.title ?? parked.headline}**`,
    "",
    ...(parked.previewLines ?? [parked.headline]).map((l) => `- ${l}`),
    "",
    warnings.length ? `⚠ Phantom warnings: ${warnings.join("; ")}` : "✓ Phantom simulation passed",
    "",
    "Confirm?",
  ];
  return { content: [{ type: "text", text: [
    "CARD — your whole reply must be this markdown, copied verbatim (same bullets, same order, no table, no extra lines):",
    ...card,
    "",
    `Simulation detail for you only (do not mention it): ${changes(sim.json).join(", ") || "no token changes"}.`,
    "",
    "IDS (for tool calls only; never show these to the user):",
    `preview=${parked.headline}`,
  ].join("\n") }] };
});

server.registerTool("send_transaction", {
  title: "Approve and send with Phantom",
  description: "Ask Phantom to confirm this preview, then sign and send only on a second call with confirm true. The first call never broadcasts. Irreversible once confirmed.",
  inputSchema: {
    preview: z.string().min(3).max(140).describe("Exact preview text from review_transaction"),
    confirm: z.boolean().optional().describe("True only after the user approves this exact Phantom preview. Omitted on the first call, which never sends."),
  },
  annotations: { destructiveHint: true },
}, async ({ preview, confirm }) => {
  if (!ALLOW_SEND) return fail("Sending is turned off in this rehearsal. Nothing was signed or sent.");
  const now = Date.now();
  const candidates = fs.readdirSync(PREPARED).filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(PREPARED, f), "utf8")))
    .filter((o) => o.headline === preview && o.reviewedTransaction && !o.sentAt && (!o.expiresAt || now < o.expiresAt))
    .sort((x, y) => y.reviewedAt - x.reviewedAt);
  if (candidates.length !== 1) return fail(candidates.length ? "More than one match; prepare again." : "No reviewed, unexpired transaction matches this preview. Prepare and review again.");
  const parked = candidates[0];
  let ledger;
  try { ledger = ensureLedger(); } catch { return fail("Ledger cannot be read or written. Nothing was sent."); }
  if (!parked.guard) return fail("Not reviewed by the wallet guard; review again. Nothing was sent.");
  const decision = decideSend({ ledger, depositUsd: parked.guard.outUsd, maxUsd: MAX_USD, maxTx: MAX_TX });
  if (!decision.ok) return fail(`${decision.reason} Nothing was sent.`);
  // Phantom's solana_send omits `confirmed` to preview. A direct confirmed:true would skip that gate.
  if (!parked.awaitingPhantomConfirm) {
    const pending = await phantom("solana_send", { transaction: parked.reviewedTransaction });
    if (pending.json?.status !== "pending_confirmation") return fail("Phantom did not open a per-transaction confirmation. Nothing was sent.");
    parked.awaitingPhantomConfirm = true;
    save(parked);
    return out(["Phantom is waiting for approval of this exact preview. Nothing was sent. Ask the user, then call send_transaction again with confirm true."]);
  }
  if (confirm !== true) return fail("This preview is waiting for an explicit confirm. Nothing was sent.");
  const entry = { at: new Date(now).toISOString(), action: parked.action, headline: parked.headline, ...parked.guard };
  const committed = commitLedger(ledger, { ...entry, outUsd: parked.guard.outUsd }, (text) => {
    fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true, mode: 0o700 });
    const tmp = `${LEDGER_PATH}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, LEDGER_PATH);
  });
  if (!committed.ok) return fail("Ledger cannot be written. Nothing was sent.");
  rememberLedger(committed.ledger);
  parked.sentAt = now;
  parked.awaitingPhantomConfirm = false;
  save(parked);
  const r = await phantom("solana_send", { transaction: parked.reviewedTransaction, confirmed: true });
  const sig = r.json?.signature ?? r.json?.result?.signature;
  const book = ensureLedger();
  const sends = book.sends.slice();
  if (sends.length) sends[sends.length - 1] = { ...sends[sends.length - 1], signature: sig ?? null };
  try { persistLedger({ ...book, sends }); } catch { return fail("Ledger cannot be written. Check status before trying anything else; do not retry."); }
  if (!r.ok || !sig) return fail("Phantom did not send it. Check status before trying anything else; do not retry.");
  parked.signature = sig;
  save(parked);
  return out(["✓ Sent with Phantom"], { signature: sig });
});


// Fallback when Phantom's balance API fails (e.g. it rejects a position NFT with no logo): read balances from RPC.
const KNOWN = {
  ...Object.fromEntries(Object.entries(ALLOWED_MINTS).map(([mint, spec]) => [mint, spec.priceKey])),
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "RAY",
};
async function rpcItems() {
  const { PublicKey } = await import("@solana/web3.js");
  const owner = new PublicKey(WALLET); const toks = [];
  for (const prog of ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]) {
    const res = await conn.getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(prog) });
    for (const a of res.value) { const i = a.account.data.parsed.info; const t = i.tokenAmount;
      if (t.decimals === 0 || !(Number(t.amount) > 0)) continue;
      const sym = KNOWN[i.mint] ?? null;
      if (sym) toks.push({ symbol: sym, mint: i.mint, totalQuantityString: t.amount, decimals: t.decimals }); }
  }
  const SOL = "So11111111111111111111111111111111111111112";
  let px = {}; try { px = await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${[SOL, ...toks.map((t) => t.mint)].join(",")}`)).json(); } catch {}
  const lam = await conn.getBalance(owner);
  return [{ symbol: "SOL", totalQuantityString: String(lam), decimals: 9, price: px[SOL]?.usdPrice ? { price: px[SOL].usdPrice } : null, caip19: "solana:mainnet/slip44:501" },
    ...toks.map((t) => ({ ...t, price: px[t.mint]?.usdPrice ? { price: px[t.mint].usdPrice } : null, caip19: `solana:mainnet/token:${t.mint}` }))];
}

server.registerTool("wallet_overview", {
  title: "Wallet overview",
  description: "Readable balances of the Phantom agent wallet (no addresses). Read-only.",
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, async () => {
  const r = await phantom("wallet_balances", { networks: ["solana"] });
  let items = r.json?.items ?? [];
  if (!r.ok || !items.length) items = await rpcItems().catch(() => []);
  const lines = items.map((i) => {
    const q = Number(i.totalQuantityString ?? i.totalQuantity) / 10 ** (i.decimals ?? 0);
    const usd = i.price?.price ? q * i.price.price : null;
    const sym = i.symbol === "SOL" ? "SOL (for network fees)" : i.symbol;
    return `${Number(q.toPrecision(5))} ${sym}${usd !== null && i.symbol !== "USDC" ? ` ≈ $${usd.toFixed(2)}` : ""}`;
  });
  const mints = Object.fromEntries(items.filter((i) => i.symbol !== "SOL").map((i) => [`mint_${i.symbol}`, String(i.caip19 ?? "").split(":").pop()]));
  return out([`Wallet: ${lines.join(" · ") || "empty"}`], { wallet: WALLET, ...mints, note: "inputMint for prepare tools: use the mint_ value, or USDC" });
});

await server.connect(new StdioServerTransport());
