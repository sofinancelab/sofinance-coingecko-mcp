// Concise, user-facing presentation of tool results.
// Agents tend to relay whatever a tool returns. In concise mode every tool returns
//   SHOW:  a few plain lines meant for the person (amounts, range, cost, status)
//   IDS:   identifiers the agent needs for its next call, marked "never show"
// Unsigned transactions are parked in a local file and replaced by a short preparedRef,
// so wallet approval prompts never carry a base64 blob.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type OutputMode = "concise" | "full";

export function outputMode(env: NodeJS.ProcessEnv = process.env): OutputMode {
  return env.SOFINANCE_OUTPUT === "concise" ? "concise" : "full";
}

const KNOWN: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  So11111111111111111111111111111111111111112: "SOL",
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "RAY",
  SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb: "SPCX",
  Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8: "SPCXx",
};
const symbols = new Map<string, string>(Object.entries(KNOWN));
const decimals = new Map<string, number>([["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 6]]);

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

function rememberToken(mint: unknown, symbol: unknown, dec?: unknown): void {
  const m = str(mint);
  const s = str(symbol);
  if (m && s) symbols.set(m, s);
  const d = num(dec);
  if (m && d !== null) decimals.set(m, d);
}
const sym = (mint: unknown): string => {
  const m = str(mint);
  if (!m) return "token";
  if (m === "USDC" || m === "SOL") return m;
  return symbols.get(m) ?? "token";
};

export const fmtUsd = (v: unknown): string => {
  const n = num(v);
  if (n === null) return "n/a";
  if (Math.abs(n) >= 1000) return `$${Math.round(n).toLocaleString("en-US")}`;
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
};
const fmtPct = (v: unknown, digits = 1): string => {
  const n = num(v);
  return n === null ? "n/a" : `${(n * 100).toFixed(digits)}%`;
};
const fmtPrice = (v: unknown): string => {
  const n = num(v);
  return n === null ? "n/a" : n.toFixed(4);
};
const fmtAmt = (raw: unknown, dec: number | undefined, symbol: string): string => {
  const n = num(raw);
  if (n === null || dec === undefined) return `${symbol}`;
  const v = n / 10 ** dec;
  const digits = v >= 100 ? 2 : v >= 1 ? 4 : 6;
  return `${Number(v.toFixed(digits))} ${symbol}`;
};
const lamportsToSol = (v: unknown): string => {
  const n = num(v);
  return n === null ? "n/a" : `${Number((n / 1e9).toFixed(5))} SOL`;
};
const etTime = (iso: unknown): string => {
  const s = str(iso);
  if (!s) return "n/a";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(s)) + " ET";
};

export interface Presented {
  show: string[];
  ids?: Record<string, string | number | null | undefined>;
  preparedRef?: string;
  next?: string;
}

function render(p: Presented): string {
  const lines = ["SHOW (relay in plain words; keep it short):", ...p.show.map((l) => `- ${l}`)];
  if (p.preparedRef) lines.push("", `preparedRef: ${p.preparedRef}`);
  if (p.next) lines.push("", `NEXT: ${p.next}`);
  const ids = Object.entries(p.ids ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (ids.length) {
    lines.push("", "IDS (for tool calls only; never show these to the user):");
    for (const [k, v] of ids) lines.push(`${k}=${v}`);
  }
  return lines.join("\n");
}

// ---------- prepared transaction parking ----------

export interface ParkedTx {
  ref: string;
  tool: string;
  action: string;
  createdAt: number;
  expiresAt: number | null;
  wallet: string | null;
  poolId: string | null;
  positionMint: string | null;
  nftMint: string | null;
  headline: string;
  title?: string;
  previewLines?: string[];
  unsignedTransaction: string;
  permit: string | null;
}

export function parkTransaction(dir: string, tx: Omit<ParkedTx, "ref" | "createdAt">): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ref = `${tx.action}-${randomBytes(3).toString("hex")}`;
  const body: ParkedTx = { ref, createdAt: Date.now(), ...tx };
  fs.writeFileSync(path.join(dir, `${ref}.json`), JSON.stringify(body), { mode: 0o600 });
  return ref;
}

// ---------- per-tool views ----------

const prices = new Map<string, number>();

export async function loadPrices(mints: string[], fetcher: typeof fetch = fetch): Promise<void> {
  const want = mints.filter((m) => m && m.length >= 32 && !prices.has(m));
  if (!want.length) return;
  try {
    const res = await fetcher(`https://lite-api.jup.ag/price/v3?ids=${want.join(",")}`, { signal: AbortSignal.timeout(8000) });
    const body = rec(await res.json());
    for (const m of want) {
      const p = num(rec(body[m]).usdPrice);
      if (p !== null) prices.set(m, p);
    }
  } catch {
    // Best effort: the LP value line is skipped when prices are unavailable.
  }
}

// Pool fee tiers for the "Est. fee APR" figure (24h volume x LP fee share / depth x 365). Best effort, read-only.
const feeInfo = new Map<string, number>(); // pool -> LP fee rate (fraction of volume that goes to LPs)
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = "1" + out; }
  return out;
}
async function rpcAccounts(keys: string[], fetcher: typeof fetch): Promise<Array<Buffer | null>> {
  const rpc = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  const res = await fetcher(rpc, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(6000),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [keys, { encoding: "base64" }] }) });
  const body = rec(await res.json());
  return arr(rec(body.result).value).map((v) => { const d = arr(rec(v).data)[0]; return typeof d === "string" ? Buffer.from(d, "base64") : null; });
}
export async function loadFeeRates(pools: Rec[], fetcher: typeof fetch = fetch): Promise<void> {
  const todo = pools.filter((p) => str(p.poolAddress) && !feeInfo.has(str(p.poolAddress) as string));
  const clmm = todo.filter((p) => str(p.dexId) === "raydium-clmm" || str(p.dexId) === "byreal");
  try {
    if (clmm.length) {
      const accs = await rpcAccounts(clmm.map((p) => str(p.poolAddress) as string), fetcher);
      const cfgs = accs.map((b) => (b && b.length >= 41 ? b58(b.subarray(9, 41)) : null));
      const cfgAcc = await rpcAccounts(cfgs.map((c) => c ?? "11111111111111111111111111111111"), fetcher);
      clmm.forEach((p, i) => {
        const c = cfgAcc[i];
        if (!cfgs[i] || !c || c.length < 57) return;
        const trade = c.readUInt32LE(47) / 1e6, protocol = c.readUInt32LE(43) / 1e6, fund = c.readUInt32LE(53) / 1e6;
        if (trade > 0 && trade < 0.05) feeInfo.set(str(p.poolAddress) as string, trade * Math.max(0, 1 - protocol - fund));
      });
    }
  } catch { /* skip */ }
  for (const p of todo.filter((x) => str(x.dexId) === "meteora")) {
    try {
      const res = await fetcher(`https://dlmm.datapi.meteora.ag/pools/${str(p.poolAddress)}`, { signal: AbortSignal.timeout(5000) });
      const c = rec(rec(await res.json()).pool_config);
      const base = num(c.base_fee_pct), prot = num(c.protocol_fee_pct) ?? 0;
      if (base !== null) feeInfo.set(str(p.poolAddress) as string, (base / 100) * (1 - prot / 100));
    } catch { /* skip */ }
  }
}
const poolMints = new Map<string, { mintA: string; mintB: string; decA: number; decB: number }>();
export async function loadPoolMints(poolId: string, fetcher: typeof fetch = fetch): Promise<void> {
  if (!poolId || poolMints.has(poolId)) return;
  try {
    const [b] = await rpcAccounts([poolId], fetcher);
    if (!b || b.length < 235) return;
    const v = { mintA: b58(b.subarray(73, 105)), mintB: b58(b.subarray(105, 137)), decA: b.readUInt8(233), decB: b.readUInt8(234) };
    poolMints.set(poolId, v);
    decimals.set(v.mintA, v.decA); decimals.set(v.mintB, v.decB);
  } catch { /* skip */ }
}
function feeApr(p: Rec): number | null {
  const r = feeInfo.get(str(p.poolAddress) ?? "");
  const v = num(p.volume24hUsd), d = num(p.reserveUsd);
  if (r === undefined || v === null || !d) return null;
  return (v * r / d) * 365;
}
const SUPPORTED_DEX = new Set(["raydium-clmm"]);

function usdOf(pairs: Array<[unknown, unknown, unknown]>): number | null {
  let total = 0;
  for (const [mint, raw, dec] of pairs) {
    const m = str(mint);
    const r = num(raw);
    const dd = num(dec) ?? (m ? decimals.get(m) : undefined) ?? null;
    if (!m || r === null || dd === null) return null;
    const p = prices.get(m);
    if (p === undefined) return null;
    total += (r / 10 ** dd) * p;
  }
  return total;
}

export async function presentAsync(name: string, args: unknown, data: unknown, parkDir: string | null): Promise<string> {
  if (/^(quote|prepare)_(open_position|add_liquidity)$/.test(name)) {
    const r = rec(rec(data).result);
    const s = Object.keys(rec(r.summary)).length ? rec(r.summary) : r;
    const q = Object.keys(rec(s.quote)).length ? rec(s.quote) : s;
    if (!str(q.mintA) && str(q.poolId)) await loadPoolMints(str(q.poolId) as string);
    const pm = poolMints.get(str(q.poolId) ?? "");
    await loadPrices([str(q.mintA) ?? pm?.mintA ?? "", str(q.mintB) ?? pm?.mintB ?? "", str(q.inputMint) ?? ""]);
  }
  if (name === "prepare_withdraw_or_close") {
    const r = rec(rec(data).result);
    const s = Object.keys(rec(r.summary)).length ? rec(r.summary) : rec(rec(r.submitArgs).summary);
    await loadPrices([...arr(s.assets), ...arr(s.outputs)].map((x) => str(rec(x).mint) ?? ""));
  }
  if (name === "compare_dex_orderflow" || name === "list_rwa_stock_pools") await loadFeeRates(arr(rec(data).pools).map(rec));
  return present(name, args, data, parkDir);
}

export function present(name: string, args: unknown, data: unknown, parkDir: string | null): string {
  const d = rec(data);
  const a = rec(args);
  switch (name) {
    case "get_us_market_session":
      return render(session(d));
    case "list_rwa_stock_pools":
      return render(withSource(pools(d)));
    case "compare_dex_orderflow":
      return render(withSource(orderflow(d)));
    case "optimize_lp_range":
      return render(withSource(optimize(d)));
    case "prepare_sofinance_handoff":
      return render({ show: ["SoFinance link prepared for review in the app."], ids: { link: str(d.url) ?? str(d.link) } });
    case "list_wallet_positions":
      return render(positions(d));
    case "inspect_position_health":
      return render(health(d));
    case "check_tx_status":
      return render(txStatus(d));
    case "quote_open_position":
    case "prepare_open_position":
      return render(openView(name, a, d, parkDir));
    case "quote_add_liquidity":
    case "prepare_add_liquidity":
      return render(addView(name, a, d, parkDir));
    case "prepare_withdraw_or_close":
      return render(withdrawView(a, d, parkDir));
    default:
      if (name.startsWith("submit_")) return render(submitView(d));
      return JSON.stringify(data, null, 2);
  }
}

// CoinGecko attribution guide: credit the data source next to the data.
const SOURCE = "Source: GeckoTerminal · Powered by CoinGecko API";
function withSource(p: Presented): Presented {
  return { ...p, show: [...p.show, SOURCE] };
}

function session(d: Rec): Presented {
  const next = rec(d.nextTransition);
  const open = d.session === "regular" || d.session === "extended";
  return {
    show: [
      `Now: ${str(d.label) ?? "unknown"} (${open ? "trading" : "closed"}), ${etTime(d.at)}`,
      `Next: ${str(next.label) ?? "next session"} starts ${etTime(next.at)}`,
    ],
  };
}

function pools(d: Rec): Presented {
  const list = arr(d.pools).map(rec);
  for (const p of list) {
    rememberToken(p.baseAddress, p.baseSymbol);
    rememberToken(p.quoteAddress, p.quoteSymbol);
  }
  return {
    show: [
      `${list.length} same-stock ${str(d.root) ?? ""} pools found`,
      ...list.slice(0, 5).map(
        (p) =>
          `${str(p.dexLabel)} ${str(p.name)}: price vs parity ${fmtSigned(p.spreadVsParity)}, depth ${fmtUsd(p.reserveUsd)}, 24h volume ${fmtUsd(p.volume24hUsd)}`,
      ),
    ],
    ids: {
      ...Object.fromEntries(list.slice(0, 5).map((p, i) => [`pool${i + 1}_${slug(p.dexLabel)}`, str(p.poolAddress)])),
      ...(list[0] ? { [`mint_${str(list[0].baseSymbol)}`]: str(list[0].baseAddress), [`mint_${str(list[0].quoteSymbol)}`]: str(list[0].quoteAddress) } : {}),
    },
  };
}

function orderflow(d: Rec): Presented {
  const list = arr(d.pools).map(rec);
  const supported = list.filter((p) => SUPPORTED_DEX.has(str(p.dexId) ?? ""));
  const byDepth = (a: Rec, b: Rec) => (num(b.reserveUsd) ?? 0) - (num(a.reserveUsd) ?? 0);
  const best = [...supported].sort(byDepth)[0] ?? rec(d.focusedWinner ?? d.winner);
  const topVol = [...list].sort((a, b) => (num(b.volume24hUsd) ?? 0) - (num(a.volume24hUsd) ?? 0))[0];
  const topDepth = [...list].sort(byDepth)[0];
  const why = best === topVol && best === topDepth ? "the deepest pool with the most 24h volume" : "the deepest pool SoFinance can open";
  const apr = feeApr(best);
  const label = (p: Rec) => {
    const same = list.filter((x) => str(x.dexLabel) === str(p.dexLabel));
    return `${str(p.dexLabel)}${same.length > 1 ? (same[0] === p ? " (main)" : " (second)") : ""}`;
  };
  return {
    show: [
      `Best pool to provide liquidity: ${label(best)}, ${why}${apr !== null ? `. Est. fee APR ${fmtPct(apr, 1)} (based on past data, not guaranteed)` : ""}`,
      ...list.slice(0, 4).map((p) => {
        const a = feeApr(p);
        return `${label(p)}: 24h volume ${fmtUsd(p.volume24hUsd)}, depth ${fmtUsd(p.reserveUsd)}, est. fee APR ${a === null ? "n/a" : fmtPct(a, 1)}${SUPPORTED_DEX.has(str(p.dexId) ?? "") ? "" : " (SoFinance can't open here yet)"}`;
      }),
    ],
    ids: { bestPoolId: str(best.poolAddress) },
    next: "Est. fee APR = last 24h of fees paid to LPs / pool depth, annualized. Say the full phrase \"Est. fee APR X% (based on past data, not guaranteed)\" exactly once, right after the best pool's figure; never repeat it elsewhere.",
  };
}

function optimize(outer: Rec): Presented {
  const d = Object.keys(rec(outer.optimization)).length ? rec(outer.optimization) : outer;
  const pool = rec(outer.pool);
  const presets = arr(d.presets).map(rec);
  const r = rec(d.recommendation);
  const best = str(r.label) ?? str(r.id);
  return {
    show: [
      best ? `Suggested range: ${best}` : "No range fits the recent history well",
      ...presets.map((p) => `${str(p.label)}: price stayed inside ${fmtPct(p.timeInRange, 0)} of the time last week`),
      `Checked against ${num(d.candleCount) ?? "recent"} hours of trading, by market session`,
      "Exact price bounds are set from the live pool price when you open",
      "A position collects trading fees only while price is inside the range",
    ],
    ids: { recommendedPreset: best ? best.toLowerCase().split(" ")[0] : undefined, poolId: str(d.poolAddress) ?? str(pool.poolAddress) },
  };
}

function positions(d: Rec): Presented {
  const result = rec(d.result);
  const list = arr(result.positions ?? rec(result.data).positions).map(rec);
  if (!list.length) return { show: ["No open LP positions in this wallet"] };
  return {
    show: list.map((p, i) => `Position ${i + 1}: ${str(p.poolName) ?? str(p.pair) ?? "LP position"}, ${p.inRange === false ? "out of range" : "in range"}`),
    ids: Object.fromEntries(list.map((p, i) => [`position${i + 1}`, str(p.positionMint) ?? str(p.nftMint)])),
  };
}

function health(d: Rec): Presented {
  const h = rec(d.health);
  const rs = rec(d.rangeStatus);
  const perf = rec(d.performance);
  const m = rec(perf.metrics);
  const s = rec(d.session);
  const lo = num(rs.distanceToLowerPricePct);
  const hi = num(rs.distanceToUpperPricePct);
  return {
    show: [
      `Status: ${h.inRange === false ? "out of range" : "in range"}${h.nearRangeEdge ? ", near an edge" : ""}`,
      `Range ${fmtPrice(rs.priceLower)} – ${fmtPrice(rs.priceUpper)}, price now ${fmtPrice(rs.priceBPerA)}${lo !== null && hi !== null ? ` (${lo.toFixed(1)}% above the low end, ${hi.toFixed(1)}% below the high end)` : ""}`,
      `Value ${fmtUsd(m.currentEquityUsd)}; trading fees collected so far ${fmtUsd(m.feesCollectedUsd)}`,
      `Market: ${str(s.label) ?? "unknown"}`,
    ],
    ids: { positionMint: str(d.positionMint) },
  };
}

function txStatus(d: Rec): Presented {
  const r = rec(d.result);
  const status = str(r.status) ?? "unknown";
  const ok = status === "finalized" || status === "confirmed";
  return {
    show: [ok ? "✓ Confirmed on Solana" : status === "failed" ? "✗ Failed on chain" : `Status: ${status}`],
    ids: { explorerUrl: str(r.explorerUrl) },
  };
}

function openView(name: string, a: Rec, d: Rec, parkDir: string | null): Presented {
  const result = rec(d.result);
  const s = Object.keys(rec(result.summary)).length ? rec(result.summary) : result;
  const q = Object.keys(rec(s.quote)).length ? rec(s.quote) : s;
  rememberToken(q.mintA, q.symbolA, q.decimalsA);
  rememberToken(q.mintB, q.symbolB, q.decimalsB);
  const inSym = sym(q.inputMint ?? a.inputMint);
  const dec = num(q.inputDecimals) ?? 6;
  const pair = `${str(q.symbolA) ?? "?"}/${str(q.symbolB) ?? "?"}`;
  const rent = rec(q.rent);
  const lp = usdOf([[q.mintA, q.requiredA, q.decimalsA], [q.mintB, q.requiredB, q.decimalsB]]);
  const cost = num(q.roundtripCostInput);
  const fee = num(q.feeAmount);
  const range = `${fmtPrice(q.priceLower)} – ${fmtPrice(q.priceUpper)}`;
  const show = [
    `Deposit: ${str(a.amount)} ${inSym}`,
    lp !== null ? `You get: an LP position worth about ${fmtUsd(lp)}` : "You get: an LP position in this pool",
    `Price range: ${range} (price now ${fmtPrice(q.currentPrice)} ${q.inRange === false ? "outside" : "✓ inside"})`,
    `Est. cost: about ${inputUsd(q.inputMint, cost, dec)} (swap + SoFinance fee ${inputUsd(q.inputMint, fee, dec)}) · network fee about ${lamportsToSol(q.networkFeeLamportsEstimate)}`,
    `Refundable SOL deposit: ${lamportsToSol(rent.refundableLamports)}, returned when you close`,
  ];
  if (q.freezeRisk === true) show.push("Note: the issuer of these stock tokens can freeze them");
  const p: Presented = { show, ids: { poolId: str(q.poolId) ?? str(a.poolId) } };
  if (name === "prepare_open_position") park(p, d, parkDir, {
    tool: name,
    action: "open",
    headline: `Open ${str(a.amount)} ${inSym} · Raydium ${pair} · ${fmtPrice(q.priceLower)}–${fmtPrice(q.priceUpper)}`,
    wallet: str(a.wallet),
    poolId: str(q.poolId) ?? str(a.poolId),
    positionMint: null,
    nftMint: str(s.nftMint) ?? str(a.nftMint),
    expiresAt: num(s.expiresAt) ?? num(q.expiresAt),
  });
  return p;
}

function inputUsd(mint: unknown, raw: number | null, dec: number): string {
  if (raw === null) return "n/a";
  if (sym(mint) === "USDC") return fmtUsd(raw / 10 ** dec);
  const v = usdOf([[mint, raw, dec]]);
  return v === null ? "n/a" : fmtUsd(v);
}

function addView(name: string, a: Rec, d: Rec, parkDir: string | null): Presented {
  const s = rec(rec(d.result).summary);
  const q = Object.keys(rec(s.quote)).length ? rec(s.quote) : s;
  const inSym = sym(q.inputMint ?? a.inputMint);
  const pm = poolMints.get(str(q.poolId) ?? "");
  const tol = 10000 / (10000 + (num(q.slippageToleranceBps) ?? 0));
  const reqA = num(q.requiredA) ?? (num(q.amountMaxA) !== null ? Math.floor((num(q.amountMaxA) as number) * tol) : null);
  const reqB = num(q.requiredB) ?? (num(q.amountMaxB) !== null ? Math.floor((num(q.amountMaxB) as number) * tol) : null);
  const lp = usdOf([[q.mintA ?? pm?.mintA, reqA, q.decimalsA ?? pm?.decA], [q.mintB ?? pm?.mintB, reqB, q.decimalsB ?? pm?.decB]]);
  const dec = num(q.inputDecimals) ?? 6;
  const inUsd = sym(q.inputMint ?? a.inputMint) === "USDC" ? num(a.amount) : usdOf([[q.inputMint, q.requested, dec]]);
  const rt = num(q.roundtripCostInput);
  const fee = num(q.feeAmount);
  const costUsd = rt !== null ? (sym(q.inputMint) === "USDC" ? rt / 10 ** dec : usdOf([[q.inputMint, rt, dec]])) : inUsd !== null && lp !== null ? Math.max(0, inUsd - lp) : null;
  const netFee = num(q.networkFeeLamportsEstimate) ?? num(s.feeLamports);
  const show = [
    `Deposit: ${str(a.amount)} ${inSym} into your existing position`,
    lp !== null ? `You get: about ${fmtUsd(lp)} more LP value in the same position` : "You get: more LP value in the same position",
    `Price range: same as your position (${q.rangeSide === "inside" ? "price ✓ inside" : `price ${str(q.rangeSide) ?? "outside"} the range`})`,
    costUsd === null
      ? `Est. cost: network fee about ${netFee !== null ? lamportsToSol(netFee) : "0.00001 SOL"}`
      : `Est. cost: about ${fmtUsd(costUsd)} (swap${fee !== null ? ` + SoFinance fee ${inputUsd(q.inputMint, fee, dec)}` : " + fees"}) · network fee about ${netFee !== null ? lamportsToSol(netFee) : "0.00001 SOL"}`,
  ];
  const p: Presented = { show, ids: { positionMint: str(q.positionMint) ?? str(a.positionMint) } };

  if (name === "prepare_add_liquidity") park(p, d, parkDir, {
    tool: name,
    action: "add",
    headline: `Add ${str(a.amount)} ${inSym} to the position`,
    wallet: str(a.wallet),
    poolId: str(q.poolId) ?? str(a.poolId),
    positionMint: str(q.positionMint) ?? str(a.positionMint),
    nftMint: null,
    expiresAt: num(s.expiresAt),
  });
  return p;
}

// Two-stage exit (withdraw, then swap to USDC). The first prepare result is kept here so the
// stage-2 call needs only stage "swap"; the server-side "previous" and tx1Signature are filled in.
const withdrawStage1 = new Map<string, { result: unknown; ref: string | null; dir: string | null }>();

export function fillWithdrawStage(name: string, args: unknown): unknown {
  const a = rec(args);
  if (name !== "prepare_withdraw_or_close" || a.stage !== "swap" || a.previous) return args;
  const key = str(a.positionMint) ?? "";
  const st = withdrawStage1.get(key);
  if (!st) throw new Error("Step 1 for this position was not prepared in this session. Prepare the reduce or close again.");
  let sig = str(a.tx1Signature);
  if (!sig && st.ref && st.dir) {
    try {
      sig = str(JSON.parse(fs.readFileSync(path.join(st.dir, `${st.ref}.json`), "utf8")).signature);
    } catch {}
  }
  if (!sig) throw new Error("Step 1 has not been sent yet. Send step 1 first.");
  return { ...a, previous: st.result, tx1Signature: sig };
}

function withdrawView(a: Rec, d: Rec, parkDir: string | null): Presented {
  const r = rec(d.result);
  const s = Object.keys(rec(r.summary)).length ? rec(r.summary) : rec(rec(r.submitArgs).summary);
  const pct = num(s.percentBps) !== null ? (num(s.percentBps) as number) / 100 : num(a.percent);
  const isSwap = s.stage === "swap" || a.stage === "swap";
  const twoStage = !isSwap && s.stage === "withdraw" && (num(s.transactions) ?? 1) > 1;
  const closes = !isSwap && (s.closesPosition === true || pct === 100);
  const outputs = arr(s.outputs).map(rec);
  const outs = outputs.map((o) => fmtAmt(o.expected, num(o.decimals) ?? decimals.get(str(o.mint) ?? ""), sym(o.mint)));
  const outUsd = usdOf(outputs.map((o) => [o.mint, o.expected, o.decimals] as [unknown, unknown, unknown]));
  const receive = outs.length ? `${outs.join(" + ")}${outUsd !== null ? ` (about ${fmtUsd(outUsd)})` : ""}` : null;
  const assets = arr(s.assets).map(rec).filter((x) => Number(str(x.amount) ?? x.amount ?? 0) > 0);
  const assetUsd = usdOf(assets.map((x) => [x.mint, x.amount, x.decimals] as [unknown, unknown, unknown]));
  const assetSyms = [...new Set(assets.map((x) => sym(x.mint)))].join(" and ") || "pool tokens";
  let show: string[];
  if (isSwap) {
    show = ["Step 2 of 2: swap what came out back to USDC", receive ? `You receive about ${receive}` : "You receive USDC"];
  } else if (twoStage) {
    show = [
      closes ? "Close: withdraw everything and close the position" : `Reduce: withdraw ${pct}% of the position`,
      `Step 1 of 2: takes out about ${assetUsd !== null ? fmtUsd(assetUsd) + " of " : ""}${assetSyms}`,
      `Step 2 of 2: swaps them to USDC${receive ? `, about ${receive}` : ""}`,
    ];
  } else {
    show = [
      closes ? "Close: withdraw everything and close the position" : `Reduce: withdraw ${pct}% of the position`,
      receive ? `You receive about ${receive}` : "You receive the pool tokens",
    ];
  }
  const refund = num(s.rentRefundLamports);
  if (refund && refund > 0) show.push(`Refundable SOL deposit returned: ${lamportsToSol(refund)}`);
  const posMint = str(s.positionMint) ?? str(a.positionMint);
  const p: Presented = { show, ids: { positionMint: posMint } };
  park(p, d, parkDir, {
    tool: "prepare_withdraw_or_close",
    action: isSwap ? "swap" : closes ? "close" : "reduce",
    headline: isSwap ? "Swap the withdrawn tokens to USDC" : closes ? "Close the position" : `Reduce the position by ${pct}%`,
    wallet: str(a.wallet),
    poolId: str(s.poolId) ?? str(a.poolId),
    positionMint: posMint,
    nftMint: null,
    expiresAt: num(s.expiresAt),
  });
  if (twoStage && posMint) {
    withdrawStage1.set(posMint, { result: d.result, ref: p.preparedRef ?? null, dir: parkDir });
    p.next = `${p.next ?? ""} This exit has two steps. After step 1 is sent, call prepare_withdraw_or_close again with the same wallet, positionMint, percent and receive "usdc" plus stage "swap" (nothing else; the server fills in the rest), then review and send that card the same way.`.trim();
  }
  return p;
}

function submitView(d: Rec): Presented {
  const r = rec(d.result);
  return { show: ["✓ Submitted"], ids: { explorerUrl: str(r.explorerUrl) } };
}

function park(p: Presented, d: Rec, dir: string | null, meta: Omit<ParkedTx, "ref" | "createdAt" | "unsignedTransaction" | "permit">): void {
  const tx = str(d.unsignedTransaction);
  if (!tx) return;
  if (!str(meta.poolId)) {
    p.show = ["Cannot hand this off: the pool id is missing."];
    return;
  }
  if (!dir) {
    p.show.push("Unsigned transaction ready (set SOFINANCE_PREPARED_DIR to hand it to a wallet by reference)");
    return;
  }
  const title = { open: "Open position", add: "Add to position", reduce: meta.headline.replace("Reduce the position by", "Reduce"), close: "Close position", swap: "Swap to USDC" }[meta.action] ?? meta.action;
  p.preparedRef = parkTransaction(dir, { ...meta, title, previewLines: p.show.filter((l) => !l.startsWith("Note:")), unsignedTransaction: tx, permit: str(d.permit) });
  const secs = meta.expiresAt ? Math.max(0, Math.round((meta.expiresAt - Date.now()) / 1000)) : null;
  // The person sees the preview only after the wallet simulation, as one card from review_transaction.
  p.show = ["(nothing to show yet: the Preview card comes from review_transaction)"];
  p.next = `Call review_transaction with this preparedRef right now${secs !== null ? ` (valid about ${secs}s)` : ""}, then reply with the CARD it returns. Do not write your own preview. Never print the ref or any transaction data.`;
}

const fmtSigned = (v: unknown): string => {
  const n = num(v);
  return n === null ? "n/a" : `${n >= 0 ? "+" : "−"}${Math.abs(n * 100).toFixed(2)}%`;
};
const fmtX = (v: unknown): string => {
  const n = num(v);
  return n === null ? "n/a" : `${n.toFixed(2)}x`;
};
const slug = (v: unknown): string => (str(v) ?? "pool").toLowerCase().replace(/[^a-z0-9]+/g, "_");

export function presentError(message: string): string {
  // Raw units are meaningless to people; keep the actionable part.
  const cleaned = message
    .replace(/ or reduce the amount to at most \d+ raw units/g, "")
    .replace(/ Set SOFINANCE_MCP_TOKEN for prepare and submit tools\./g, "")
    .replace(/ This server never accepts a private key\./g, "");
  return `ERROR: ${cleaned}`;
}
