// Wallet bridge MCP between SoFinance prepare tools and Phantom.
// The agent (and the approval prompt) only ever sees a short preparedRef and a readable headline, never a base64 transaction.
//  - create_position_mint: fresh keypair for the Raydium position NFT (holds no funds)
//  - review_transaction:   decode + safety checks + Phantom simulate, readable preview
//  - send_transaction:     Phantom solana_send(confirmed) on a reviewed ref
//
// Sending is OFF unless BRIDGE_ALLOW_SEND=1. Leave that variable unset for any rehearsal or CI run.
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import bs58 from "bs58";
import { Connection, Keypair, VersionedTransaction } from "@solana/web3.js";

const WALLET = process.env.BRIDGE_WALLET;
const PREPARED = process.env.SOFINANCE_PREPARED_DIR;
const KEYS = process.env.BRIDGE_MINT_KEYS;
const ALLOWED_POOLS = new Set((process.env.BRIDGE_ALLOWED_POOLS ?? "").split(",").filter(Boolean));
const ALLOW_SEND = process.env.BRIDGE_ALLOW_SEND === "1";
const PHANTOM_BIN = process.env.BRIDGE_PHANTOM_BIN;
const CLMM = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
const PROGRAMS = new Map([
  [CLMM, "Raydium CLMM"],
  ["ComputeBudget111111111111111111111111111111", "compute budget"],
  ["ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "token account setup"],
  ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", "Jupiter swap"],
  ["11111111111111111111111111111111", "system"],
  ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "token"],
  ["TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "token-2022"],
  ["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "memo"],
]);
// Hard guards (approve-once safety): token allow list, per-tx and cumulative USD caps, tx count cap.
const MAX_USD = Number(process.env.BRIDGE_MAX_USD ?? 13);
const MAX_TX = Number(process.env.BRIDGE_MAX_TX ?? 8);
const LEDGER = process.env.BRIDGE_LEDGER || null;
const OK_SYMBOLS = new Set(["USDC", "SPCX", "SPCXx", "SOL"]);
const PRICE_MINTS = { SPCX: "SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb", SPCXx: "Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8", SOL: "So11111111111111111111111111111111111111112" };
const readLedger = () => (LEDGER && fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER, "utf8")) : { count: 0, outUsd: 0, sends: [] });
const writeLedger = (l) => { if (LEDGER) fs.writeFileSync(LEDGER, JSON.stringify(l, null, 1), { mode: 0o600 }); };
async function usdPrices() {
  const p = { USDC: 1 };
  try {
    const body = await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${Object.values(PRICE_MINTS).join(",")}`, { signal: AbortSignal.timeout(8000) })).json();
    for (const [s, m] of Object.entries(PRICE_MINTS)) if (body[m]?.usdPrice) p[s] = body[m].usdPrice;
  } catch {}
  return p;
}
async function guard(sim, parked) {
  const problems = [];
  if (!sim || Object.entries(sim).some(([k, v]) => /error/i.test(k) && v)) problems.push("simulation reported an error");
  if ((sim?.warnings ?? []).length) problems.push("Phantom raised a warning");
  const px = await usdPrices();
  let outUsd = 0, inUsd = 0, solOut = 0;
  for (const e of sim?.expectedChanges ?? []) {
    const a = e.asset ?? {}; const plus = e.changeSign === "PLUS";
    if (a.type === "collectible") {
      if (!((parked.action === "open" && plus) || (parked.action === "close" && !plus))) problems.push("unexpected NFT movement");
      continue;
    }
    const sym = a.type === "native" ? "SOL" : a.symbol;
    const amt = Number(a.amount) / 10 ** (a.type === "native" ? 9 : (a.decimals ?? 0));
    if (!OK_SYMBOLS.has(sym)) { problems.push(`unexpected token ${sym ?? "?"}`); continue; }
    if (sym === "SOL") { if (!plus) solOut += amt; continue; }
    if (px[sym] === undefined) { problems.push(`no price for ${sym}`); continue; }
    if (plus) inUsd += amt * px[sym]; else outUsd += amt * px[sym];
  }
  if (solOut > 0.012) problems.push(`SOL out ${solOut.toFixed(5)} above 0.012`);
  if (Math.max(outUsd, inUsd) > MAX_USD) problems.push(`moves $${Math.max(outUsd, inUsd).toFixed(2)}, above the $${MAX_USD} per-step cap`);
  const L = readLedger();
  // Cumulative cap counts money put into the pool (open/add). Exit steps (reduce/close/swap back to USDC) stay under the per-step cap.
  const depositUsd = parked.action === "open" || parked.action === "add" ? outUsd : 0;
  if (parked.action === "swap" && !(inUsd > 0)) problems.push("exit swap returns nothing");
  if (L.outUsd + depositUsd > MAX_USD) problems.push(`total deposited would reach $${(L.outUsd + depositUsd).toFixed(2)}, above the $${MAX_USD} cap`);
  if (L.count >= MAX_TX) problems.push(`already sent ${L.count} transactions (cap ${MAX_TX})`);
  return { problems, outUsd: depositUsd, movedOutUsd: outUsd, inUsd, solOut };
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
  const expected = new Set([WALLET, ...(parked.nftMint ? [parked.nftMint] : [])]);
  const problems = [];
  if (signers[0] !== WALLET) problems.push("fee payer is not your wallet");
  if (!signers.every((s) => expected.has(s))) problems.push("unexpected signer");
  const all = [...keys];
  for (const l of m.addressTableLookups ?? []) {
    const t = await conn.getAddressLookupTable(l.accountKey);
    const addrs = t.value?.state.addresses ?? [];
    for (const i of [...l.writableIndexes, ...l.readonlyIndexes]) all.push(addrs[i]?.toBase58());
  }
  const programs = [...new Set(m.compiledInstructions.map((ix) => all[ix.programIdIndex]))];
  const unknown = programs.filter((p) => !PROGRAMS.has(p));
  if (unknown.length) problems.push(`unrecognised program ${unknown.map((p) => p.slice(0, 4) + "…").join(", ")}`);
  if (parked.action === "swap") {
    // Step 2 of an exit: Jupiter swap of the withdrawn tokens back to USDC, only right after step 1 of this position was sent.
    if (!programs.includes("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4")) problems.push("exit swap does not use Jupiter");
    const last = readLedger().sends.at(-1);
    if (!last || !["reduce", "close"].includes(last.action) || !last.signature) problems.push("no step 1 was sent just before this swap");
  } else {
    if (!programs.includes(CLMM)) problems.push("does not call Raydium CLMM");
    if (parked.poolId && !all.includes(parked.poolId)) problems.push("does not touch the selected pool");
  }
  if (ALLOWED_POOLS.size && parked.poolId && !ALLOWED_POOLS.has(parked.poolId)) problems.push("pool is not on the allow list");
  return { problems, programs: programs.map((p) => PROGRAMS.get(p) ?? "?") };
}

function solChange(sim) {
  const list = sim?.expectedChanges ?? [];
  const e = list.find((x) => x.asset?.type === "native");
  if (!e) return null;
  return (e.changeSign === "PLUS" ? 1 : -1) * Number(e.asset.amount) / 1e9;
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
  fs.writeFileSync(`${KEYS}/${pub}.json`, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return out(["Position NFT key ready"], { nftMint: pub });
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
  const { problems, programs } = await inspect(tx, parked);
  if (problems.length) return fail(`Blocked: ${problems.join("; ")}`);
  if (parked.nftMint) {
    const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${KEYS}/${parked.nftMint}.json`, "utf8"))));
    tx.sign([kp]);
  }
  const serialized = Buffer.from(tx.serialize());
  const sim = await phantom("simulate", { chainId: "solana:mainnet", type: "transaction", params: { transactions: [bs58.encode(serialized)], method: "signAndSendTransaction" } });
  if (!sim.ok || !sim.json) return fail("Phantom could not simulate this transaction.");
  const warnings = (sim.json.warnings ?? []).map((w) => w.message);
  const g = await guard(sim.json, parked);
  if (g.problems.length) return fail(`Blocked by wallet guard: ${g.problems.join("; ")}. Nothing was signed or sent.`);
  parked.guard = { outUsd: g.outUsd, movedOutUsd: g.movedOutUsd, inUsd: g.inUsd, solOut: g.solOut };
  const fee = Number(sim.json.advancedDetails?.totalFee ?? 0) / 1e9;
  const sol = solChange(sim.json);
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
  description: "Sign and send the reviewed transaction with Phantom. Pass the exact preview text from review_transaction; the approval prompt shows only that sentence. Irreversible.",
  inputSchema: { preview: z.string().min(3).max(140).describe("Exact preview text from review_transaction") },
  annotations: { destructiveHint: true },
}, async ({ preview }) => {
  if (!ALLOW_SEND) return fail("Sending is turned off in this rehearsal. Nothing was signed or sent.");
  const now = Date.now();
  const candidates = fs.readdirSync(PREPARED).filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(PREPARED, f), "utf8")))
    .filter((o) => o.headline === preview && o.reviewedTransaction && !o.sentAt && (!o.expiresAt || now < o.expiresAt))
    .sort((x, y) => y.reviewedAt - x.reviewedAt);
  if (candidates.length !== 1) return fail(candidates.length ? "More than one match; prepare again." : "No reviewed, unexpired transaction matches this preview. Prepare and review again.");
  const parked = candidates[0];
  const L = readLedger();
  if (!parked.guard) return fail("Not reviewed by the wallet guard; review again. Nothing was sent.");
  if (L.count >= MAX_TX) return fail(`Transaction cap reached (${MAX_TX}). Nothing was sent.`);
  if (L.outUsd + parked.guard.outUsd > MAX_USD) return fail(`Total cap $${MAX_USD} would be exceeded. Nothing was sent.`);
  parked.sentAt = now;
  save(parked);
  L.count += 1; L.outUsd += parked.guard.outUsd;
  L.sends.push({ at: new Date(now).toISOString(), action: parked.action, headline: parked.headline, ...parked.guard });
  writeLedger(L);
  const r = await phantom("solana_send", { transaction: parked.reviewedTransaction, confirmed: true });
  const sig = r.json?.signature ?? r.json?.result?.signature;
  L.sends[L.sends.length - 1].signature = sig ?? null; writeLedger(L);
  if (!r.ok || !sig) return fail("Phantom did not send it. Check status before trying anything else; do not retry.");
  parked.signature = sig;
  save(parked);
  return out(["✓ Sent with Phantom"], { signature: sig });
});


// Fallback when Phantom's balance API fails (e.g. it rejects a position NFT with no logo): read balances from RPC.
const KNOWN = { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC", "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "RAY" };
async function rpcItems() {
  const { PublicKey } = await import("@solana/web3.js");
  const owner = new PublicKey(WALLET); const toks = [];
  for (const prog of ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]) {
    const res = await conn.getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(prog) });
    for (const a of res.value) { const i = a.account.data.parsed.info; const t = i.tokenAmount;
      if (t.decimals === 0 || !(Number(t.amount) > 0)) continue;
      const sym = KNOWN[i.mint] ?? (i.mint.startsWith("SPCX") ? "SPCX" : i.mint.startsWith("Xs3o") ? "SPCXx" : null);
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
