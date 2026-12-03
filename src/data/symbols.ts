/**
 * Same-stock means one side is the root ticker and the other is that ticker
 * plus the xStock suffix (NVDA/NVDAx, SPCX/SPCXx, ANT/ANTx).
 */

export const KNOWN_ROOTS = [
  "SPCX",
  "ANT",
  "NVDA",
  "TSLA",
  "SPY",
  "AAPL",
  "MSFT",
  "GOOGL",
  "GOOG",
  "AMZN",
  "META",
  "COIN",
  "MSTR",
  "QQQ",
  "GLD",
  "NFLX",
  "AMD",
  "AVGO",
  "PLTR",
  "HOOD",
  "IWM",
  "DIA",
  "BAC",
  "JPM",
  "XOM",
  "GS",
  "COST",
  "WMT",
  "DIS",
  "INTC",
  "IBM",
  "ORCL",
  "CRM",
  "UBER",
  "ABNB",
  "PYPL",
  "SHOP",
  "RBLX",
] as const;

const KNOWN_ROOT_SET = new Set<string>(KNOWN_ROOTS);

/** Non-stock assets that must not be treated as a same-stock root. */
const NON_STOCK = new Set([
  "SOL",
  "WSOL",
  "USDC",
  "USDT",
  "USD",
  "USD1",
  "PYUSD",
  "UXD",
  "USDS",
  "DAI",
  "EURC",
  "BTC",
  "ETH",
  "WBTC",
  "WETH",
  "JUP",
  "RAY",
  "ORCA",
  "BONK",
  "MSOL",
  "JITO",
  "STSOL",
]);

export interface SymbolFamily {
  /** Ticker as entered, compacted. */
  input: string;
  root: string;
  /** Root plus the xStock suffix, in the casing venues publish (NVDAx, SPCXx). */
  xStock: string;
}

export function symbolFamily(input: string): SymbolFamily {
  const compact = input.trim().replace(/[^A-Za-z0-9]/g, "");
  const upper = compact.toUpperCase();
  let root = upper;
  if (upper.endsWith("XX")) {
    root = upper.slice(0, -1);
  } else if (compact.endsWith("x")) {
    root = upper.slice(0, -1);
  } else if (upper.endsWith("X")) {
    const stripped = upper.slice(0, -1);
    if (KNOWN_ROOT_SET.has(stripped)) root = stripped;
  }
  return { input: upper, root, xStock: `${root}x` };
}

export function isSameStockPair(base: string, quote: string): boolean {
  return pairRoot(base, quote) !== null;
}

/** Root ticker when the two symbols are a same-stock pair, otherwise null. */
export function pairRoot(base: string, quote: string): string | null {
  const left = base.trim();
  const right = quote.trim();
  if (!left || !right) return null;
  const a = left.toUpperCase();
  const b = right.toUpperCase();
  if (a === b) return null;
  const aIsX = a === `${b}X`;
  const bIsX = b === `${a}X`;
  if (!aIsX && !bIsX) return null;
  const root = aIsX ? b : a;
  if (!/^[A-Z][A-Z0-9]{0,5}$/.test(root)) return null;
  if (NON_STOCK.has(root)) return null;
  return root;
}

export function symbolInFamily(symbol: string, root: string): boolean {
  const upper = symbol.trim().toUpperCase();
  return upper === root.toUpperCase() || upper === `${root.toUpperCase()}X`;
}

export function parsePoolName(name: string): { base: string; quote: string } | null {
  const cleaned = name.replace(/\s+\d+(?:\.\d+)?%\s*$/, "").trim();
  const parts = cleaned.split("/").map((part) => part.trim());
  if (parts.length !== 2) return null;
  const base = parts[0];
  const quote = parts[1];
  if (!base || !quote) return null;
  return { base, quote };
}
