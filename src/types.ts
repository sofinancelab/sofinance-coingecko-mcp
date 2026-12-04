import type { FEE_DISCLAIMER } from "./constants.js";

export type DataSource = "geckoterminal" | "coingecko" | "fixture";

export type ApiTier = "pro" | "demo" | "public";

export type DexFamily = "raydium_clmm" | "meteora_dlmm" | "orca_whirlpool" | "other";

export type SessionId = "regular" | "extended" | "overnight_closed" | "weekend_closed";

export type Timeframe = "hour" | "day";

export interface PoolSnapshot {
  dataSource: DataSource;
  network: "solana";
  poolAddress: string;
  name: string;
  dexId: string;
  dexFamily: DexFamily;
  dexLabel: string;
  baseSymbol: string;
  quoteSymbol: string;
  rootSymbol: string;
  baseAddress: string;
  quoteAddress: string;
  /** Base token priced in the quote token. Same-stock pools sit near 1. */
  price: number | null;
  /** price - 1. Positive means the base token is rich versus the quote. */
  spreadVsParity: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  /** Fee tier in percent. 0.25 means 0.25%. Null when the snapshot omits it. */
  feeTierPct: number | null;
  priceChange24hPct: number | null;
  fetchedAt: string;
}

export interface PoolListResult {
  dataSource: DataSource;
  symbol: string;
  root: string;
  pools: PoolSnapshot[];
  scanned: number;
  note: string;
}

export interface Candle {
  /** Unix seconds. Candle open time. */
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** USD notional when the source provided it, otherwise token volume. */
  volume: number;
}

export interface OhlcvSeries {
  dataSource: DataSource;
  poolAddress: string;
  timeframe: Timeframe;
  priceBasis: "pair";
  volumeBasis: "usd" | "token";
  candles: Candle[];
}

export interface MarketData {
  listSameStockPools(symbol: string, limit?: number): Promise<PoolListResult>;
  getPool(address: string): Promise<PoolSnapshot | null>;
  getOhlcv(address: string, timeframe: Timeframe, limit: number): Promise<OhlcvSeries>;
}

export interface DisclaimerCarrier {
  disclaimer: typeof FEE_DISCLAIMER;
}
