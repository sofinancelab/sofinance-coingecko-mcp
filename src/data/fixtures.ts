import type { Candle, MarketData, OhlcvSeries, PoolListResult, PoolSnapshot, Timeframe } from "../types.js";
import { symbolFamily } from "./symbols.js";

/**
 * Synthetic rows for unit tests. Every row is labeled dataSource "fixture".
 * These numbers are not live market prints.
 */

const FETCHED_AT = "2026-01-01T00:00:00.000Z";

function pool(root: string, partial: Omit<PoolSnapshot, "dataSource" | "network" | "rootSymbol" | "fetchedAt" | "spreadVsParity"> & { price: number | null }): PoolSnapshot {
  return {
    ...partial,
    dataSource: "fixture",
    network: "solana",
    rootSymbol: root,
    spreadVsParity: partial.price === null ? null : partial.price - 1,
    fetchedAt: FETCHED_AT,
  };
}

export function fixturePools(symbol: string): PoolSnapshot[] {
  const { root, xStock } = symbolFamily(symbol);
  const name = `${root} / ${xStock}`;
  return [
    pool(root, {
      poolAddress: "RayFix11111111111111111111111111111111",
      name,
      dexId: "raydium-clmm",
      dexFamily: "raydium_clmm",
      dexLabel: "Raydium CLMM",
      baseSymbol: root,
      quoteSymbol: xStock,
      baseAddress: "MintBase1111111111111111111111111111111",
      quoteAddress: "MintQuote111111111111111111111111111111",
      price: 1.001,
      reserveUsd: 500_000,
      volume24hUsd: 1_000_000,
      feeTierPct: null,
      priceChange24hPct: 0.1,
    }),
    pool(root, {
      poolAddress: "MetFix11111111111111111111111111111111",
      name,
      dexId: "meteora",
      dexFamily: "meteora_dlmm",
      dexLabel: "Meteora DLMM",
      baseSymbol: root,
      quoteSymbol: xStock,
      baseAddress: "MintBase1111111111111111111111111111111",
      quoteAddress: "MintQuote111111111111111111111111111111",
      price: 1.002,
      reserveUsd: 800_000,
      volume24hUsd: 400_000,
      feeTierPct: 0.25,
      priceChange24hPct: -0.2,
    }),
    pool(root, {
      poolAddress: "AorcaFix1111111111111111111111111111111",
      name,
      dexId: "orca",
      dexFamily: "orca_whirlpool",
      dexLabel: "Orca Whirlpool",
      baseSymbol: xStock,
      quoteSymbol: root,
      baseAddress: "MintQuote111111111111111111111111111111",
      quoteAddress: "MintBase1111111111111111111111111111111",
      price: 0.999,
      reserveUsd: 50_000,
      volume24hUsd: 100_000,
      feeTierPct: null,
      priceChange24hPct: 0,
    }),
  ];
}

/** Flat pair-price path around parity, for a stable tight-range result. */
export function fixtureCandles(): Candle[] {
  const candles: Candle[] = [];
  const start = Date.parse("2026-12-03T15:00:00.000Z") / 1000;
  for (let i = 0; i < 10; i += 1) {
    candles.push({
      timestamp: start + i * 3600,
      open: 1,
      high: 1.0002,
      low: 0.9998,
      close: 1,
      volume: 10,
    });
  }
  return candles;
}

export class FixtureMarketData implements MarketData {
  constructor(private readonly symbolHint = "NVDA") {}

  async listSameStockPools(symbol: string, limit = 12): Promise<PoolListResult> {
    const family = symbolFamily(symbol || this.symbolHint);
    const pools = fixturePools(family.root).slice(0, limit);
    return {
      dataSource: "fixture",
      symbol,
      root: family.root,
      pools,
      scanned: pools.length,
      note: "FIXTURE DATA. Synthetic same-stock pools for tests, not live prints.",
    };
  }

  async getPool(address: string): Promise<PoolSnapshot | null> {
    const pools = fixturePools(this.symbolHint);
    return pools.find((item) => item.poolAddress === address) ?? null;
  }

  async getOhlcv(address: string, timeframe: Timeframe, _limit: number): Promise<OhlcvSeries> {
    return {
      dataSource: "fixture",
      poolAddress: address,
      timeframe,
      priceBasis: "pair",
      volumeBasis: "usd",
      candles: fixtureCandles(),
    };
  }
}
