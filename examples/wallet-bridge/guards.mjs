// Pure checks for the Phantom wallet bridge. No disk, no network, no key material.

export const HARD_MAX_USD = 13;
export const HARD_MAX_TX = 8;
export const DEMO_POOL = "DUzBLHZ5RZdftPuWVijsvjupndogRM1adGJpsR7YTJro";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SPCX_MINT = "SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb";
export const SPCXX_MINT = "Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8";
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const CLMM = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
export const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

export const KNOWN_PROGRAMS = new Set([
  CLMM,
  "ComputeBudget111111111111111111111111111111",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  JUPITER,
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
]);

/** Mint allowlist. Decimals are the on-chain mint values, not the symbol. */
export const ALLOWED_MINTS = {
  [USDC_MINT]: { decimals: 6, priceKey: "USDC" },
  [SPCX_MINT]: { decimals: 6, priceKey: "SPCX" },
  [SPCXX_MINT]: { decimals: 8, priceKey: "SPCXx" },
  [SOL_MINT]: { decimals: 9, priceKey: "SOL" },
};

const KNOWN_SYMBOLS = new Set(["USDC", "SPCX", "SPCXx", "SOL"]);

export function parseHardCap(raw, hardMax) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return hardMax;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n)) throw new Error(`cap is not a finite number (ceiling ${hardMax})`);
  return Math.min(n, hardMax);
}

export function capsFromEnv(env = {}) {
  return {
    maxUsd: parseHardCap(env.BRIDGE_MAX_USD, HARD_MAX_USD),
    maxTx: parseHardCap(env.BRIDGE_MAX_TX, HARD_MAX_TX),
  };
}

/** Empty or missing config stays on the demo SPCX pool. The check cannot be turned off. */
export function resolvePoolAllowlist(raw) {
  const ids = String(raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set(ids.length ? ids : [DEMO_POOL]);
}

export function emptyLedger() {
  return { count: 0, outUsd: 0, sends: [] };
}

export function loadLedgerText(text) {
  if (text === undefined || text === null || String(text).trim() === "") {
    return { ok: false, reason: "ledger cannot be read" };
  }
  try {
    const data = JSON.parse(String(text));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("shape");
    if (!Number.isFinite(data.count) || data.count < 0 || !Number.isSafeInteger(data.count)) throw new Error("count");
    if (!Number.isFinite(data.outUsd) || data.outUsd < 0) throw new Error("usd");
    if (!Array.isArray(data.sends)) throw new Error("sends");
    return { ok: true, ledger: { count: data.count, outUsd: data.outUsd, sends: data.sends } };
  } catch {
    return { ok: false, reason: "ledger cannot be read" };
  }
}

/** A missing ledger is a refusal, never a fresh zero that resets the cap. */
export function ledgerForGuard(loaded) {
  if (!loaded || loaded.ok !== true || !loaded.ledger) return null;
  return loaded.ledger;
}

export function decideSend({ ledger, depositUsd, maxUsd, maxTx }) {
  if (!ledger || !Number.isFinite(ledger.count) || !Number.isFinite(ledger.outUsd)) {
    return { ok: false, reason: "Ledger cannot be read." };
  }
  if (!Number.isFinite(depositUsd) || depositUsd < 0) {
    return { ok: false, reason: "Reviewed amount is not a finite deposit." };
  }
  if (ledger.count >= maxTx) return { ok: false, reason: `Transaction cap reached (${maxTx}).` };
  if (ledger.outUsd + depositUsd > maxUsd) return { ok: false, reason: `Total cap $${maxUsd} would be exceeded.` };
  return { ok: true };
}

export function commitLedger(ledger, entry, write) {
  const next = {
    count: ledger.count + 1,
    outUsd: ledger.outUsd + entry.outUsd,
    sends: [...ledger.sends, entry],
  };
  try {
    write(JSON.stringify(next));
  } catch {
    return { ok: false, reason: "ledger cannot be written", ledger };
  }
  return { ok: true, ledger: next };
}

export function resolveMint(asset, change) {
  if (asset?.type === "native") return SOL_MINT;
  const sources = [asset, change];
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const key of ["mint", "address", "tokenAddress"]) {
      if (typeof src[key] === "string" && src[key].length >= 32) return src[key];
    }
    if (typeof src.caip19 === "string") {
      const part = src.caip19.split("/token:")[1];
      if (part) return part;
    }
    if (Array.isArray(src.metadata)) {
      for (const row of src.metadata) {
        if (row && /mint/i.test(String(row.label ?? "")) && typeof row.value === "string" && row.value.length >= 32) {
          return row.value;
        }
      }
    }
  }
  return null;
}

export function parseRawAmount(amount) {
  if (typeof amount === "bigint") {
    if (amount < 0n) return { ok: false, reason: "negative amount" };
    if (amount > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, reason: "overflow amount" };
    return { ok: true, value: Number(amount) };
  }
  if (typeof amount === "number") {
    if (amount < 0) return { ok: false, reason: "negative amount" };
    if (!Number.isFinite(amount) || !Number.isSafeInteger(amount)) return { ok: false, reason: "overflow amount" };
    return { ok: true, value: amount };
  }
  if (typeof amount === "string") {
    const t = amount.trim();
    if (t.startsWith("-")) return { ok: false, reason: "negative amount" };
    if (!/^\d+$/.test(t)) return { ok: false, reason: "overflow amount" };
    const n = Number(t);
    if (!Number.isSafeInteger(n)) return { ok: false, reason: "overflow amount" };
    return { ok: true, value: n };
  }
  return { ok: false, reason: "overflow amount" };
}

export function evaluateGuard({ sim, parked, prices = {}, ledger, maxUsd, maxTx }) {
  const problems = [];
  if (!sim || Object.entries(sim).some(([k, v]) => /error/i.test(k) && v)) problems.push("simulation reported an error");
  if ((sim?.warnings ?? []).length) problems.push("Phantom raised a warning");
  const px = { USDC: 1, ...prices };
  let outUsd = 0;
  let inUsd = 0;
  let solOut = 0;
  for (const e of sim?.expectedChanges ?? []) {
    if (e?.type === "MessageOnly") continue;
    const a = e?.asset ?? {};
    const plus = e?.changeSign === "PLUS";
    if (a.type === "collectible") {
      if (!((parked.action === "open" && plus) || (parked.action === "close" && !plus))) problems.push("unexpected NFT movement");
      continue;
    }
    const mint = resolveMint(a, e);
    const spec = mint ? ALLOWED_MINTS[mint] : undefined;
    if (!spec) {
      problems.push(a.symbol && KNOWN_SYMBOLS.has(a.symbol) ? `unexpected mint for ${a.symbol}` : `unexpected token ${a.symbol ?? "?"}`);
      continue;
    }
    if (a.decimals !== spec.decimals) {
      problems.push("wrong decimals");
      continue;
    }
    const raw = parseRawAmount(a.amount);
    if (!raw.ok) {
      problems.push(raw.reason);
      continue;
    }
    const amt = raw.value / 10 ** spec.decimals;
    if (!Number.isFinite(amt)) {
      problems.push("overflow amount");
      continue;
    }
    if (spec.priceKey === "SOL") {
      if (!plus) solOut += amt;
      continue;
    }
    if (px[spec.priceKey] === undefined) {
      problems.push(`no price for ${spec.priceKey}`);
      continue;
    }
    const usd = amt * px[spec.priceKey];
    if (!Number.isFinite(usd)) {
      problems.push("overflow amount");
      continue;
    }
    if (plus) inUsd += usd;
    else outUsd += usd;
  }
  if (solOut > 0.012) problems.push(`SOL out ${solOut.toFixed(5)} above 0.012`);
  if (Math.max(outUsd, inUsd) > maxUsd) problems.push(`moves $${Math.max(outUsd, inUsd).toFixed(2)}, above the $${maxUsd} per-step cap`);
  const depositUsd = parked.action === "open" || parked.action === "add" ? outUsd : 0;
  if (parked.action === "swap" && !(inUsd > 0)) problems.push("exit swap returns nothing");
  if (!ledger) problems.push("ledger cannot be read");
  else {
    if (ledger.outUsd + depositUsd > maxUsd) problems.push(`total deposited would reach $${(ledger.outUsd + depositUsd).toFixed(2)}, above the $${maxUsd} cap`);
    if (ledger.count >= maxTx) problems.push(`already sent ${ledger.count} transactions (cap ${maxTx})`);
  }
  return { problems, outUsd: depositUsd, movedOutUsd: outUsd, inUsd, solOut };
}

export function inspectScope({ wallet, signers, accounts, programIds, parked, allowedPools, ledger }) {
  const problems = [];
  if (!wallet || signers[0] !== wallet) problems.push("fee payer is not your wallet");
  const expected = new Set([wallet, ...(parked.nftMint ? [parked.nftMint] : [])]);
  if (!signers.every((s) => expected.has(s))) problems.push("unexpected signer");
  const unknown = programIds.filter((p) => p && !KNOWN_PROGRAMS.has(p));
  if (unknown.length) problems.push(`unrecognised program ${unknown.map((p) => p.slice(0, 4) + "…").join(", ")}`);
  if (!parked.poolId) problems.push("missing poolId");
  else if (!allowedPools.has(parked.poolId)) problems.push("pool is not on the allow list");
  if (parked.action === "swap") {
    if (!programIds.includes(JUPITER)) problems.push("exit swap does not use Jupiter");
    if (!ledger) problems.push("ledger cannot be read");
    else {
      const last = ledger.sends.at(-1);
      if (!last || !["reduce", "close"].includes(last.action) || !last.signature) problems.push("no step 1 was sent just before this swap");
    }
  } else {
    if (!programIds.includes(CLMM)) problems.push("does not call Raydium CLMM");
    if (parked.poolId && !accounts.includes(parked.poolId)) problems.push("does not touch the selected pool");
  }
  return { problems, programs: programIds.map((p) => (KNOWN_PROGRAMS.has(p) ? p : "?")) };
}
