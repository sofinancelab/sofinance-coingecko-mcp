import { authHeaders, dataSourceForTier, loadConfig, type AppConfig } from "../config.js";
import { MarketDataError } from "../errors.js";
import type { DataSource, MarketData, OhlcvSeries, PoolListResult, PoolSnapshot, Timeframe } from "../types.js";
import { TtlCache } from "./cache.js";
import { fetchJson, type FetchJsonDeps } from "./http.js";
import { extractResources, parseOhlcvList, parsePoolResource, toSnapshot, type ParsedCandle, type ParsedPoolDraft } from "./parse.js";
import { symbolFamily, symbolInFamily } from "./symbols.js";

export interface ClientOptions {
  config?: AppConfig;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface QueueState {
  tail: Promise<void>;
  nextAt: number;
}

export class GeckoTerminalClient implements MarketData {
  readonly config: AppConfig;
  private readonly fetchDeps: FetchJsonDeps;
  private readonly now: () => number;
  private readonly cache: TtlCache<unknown>;
  private readonly queue: QueueState = { tail: Promise.resolve(), nextAt: 0 };

  constructor(options: ClientOptions = {}) {
    this.config = options.config ?? loadConfig(options.env);
    this.fetchDeps = {};
    if (options.fetchFn) this.fetchDeps.fetchFn = options.fetchFn;
    if (options.sleepFn) this.fetchDeps.sleepFn = options.sleepFn;
    this.now = options.now ?? Date.now;
    this.cache = new TtlCache<unknown>(this.config.searchCacheTtlMs, this.now);
  }

  async listSameStockPools(symbol: string, limit = 12): Promise<PoolListResult> {
    const family = symbolFamily(symbol);
    if (!family.root) throw new MarketDataError("Ticker is empty");
    const capped = clamp(limit, 1, 25);
    const cacheKey = `list:${family.root}:${capped}`;
    const cached = this.cache.get(cacheKey);
    if (isPoolList(cached)) return cached;

    const drafts = new Map<string, ParsedPoolDraft>();
    const absorb = (rows: ParsedPoolDraft[]): void => {
      for (const row of rows) drafts.set(row.poolAddress, row);
    };

    absorb(await this.searchPools(`${family.root}x`));
    let snapshots = this.sameStockSnapshots([...drafts.values()], family.root);
    if (snapshots.length === 0) {
      absorb(await this.searchPools(family.root));
      snapshots = this.sameStockSnapshots([...drafts.values()], family.root);
    }

    if (!coversFocusVenues(snapshots)) {
      const tokenAddresses = familyMints([...drafts.values()], family.root);
      for (const address of tokenAddresses.slice(0, 2)) {
        try {
          absorb(await this.tokenPools(address));
        } catch (error) {
          if (snapshots.length === 0) throw error;
        }
      }
      snapshots = this.sameStockSnapshots([...drafts.values()], family.root);
    }
    snapshots.sort(byVolumeDesc);
    const pools = snapshots.slice(0, capped);
    const result: PoolListResult = {
      dataSource: this.dataSource,
      symbol: symbol.trim(),
      root: family.root,
      pools,
      scanned: drafts.size,
      note:
        pools.length > 0
          ? `Same-stock ${family.root}/${family.xStock} pools on Solana. Stablecoin and SOL pairs are excluded.`
          : `No same-stock ${family.root}/${family.xStock} pool was in this public Solana scan. Stablecoin and SOL pairs are excluded.`,
    };
    this.cache.set(cacheKey, result, this.config.searchCacheTtlMs);
    return result;
  }

  async getPool(address: string): Promise<PoolSnapshot | null> {
    const trimmed = address.trim();
    if (!trimmed) return null;
    const payload = await this.getCached(
      this.url(`/networks/solana/pools/${encodeURIComponent(trimmed)}`),
      this.config.searchCacheTtlMs,
    );
    const resource = extractResources(payload)[0];
    if (!resource) return null;
    const draft = parsePoolResource(resource);
    if (!draft) return null;
    return toSnapshot(draft, this.dataSource, new Date(this.now()).toISOString());
  }

  async getOhlcv(address: string, timeframe: Timeframe, limit: number): Promise<OhlcvSeries> {
    const capped = clamp(limit, 1, 1000);
    const cacheKey = `ohlcv:${address}:${timeframe}:${capped}`;
    const cached = this.cache.get(cacheKey);
    if (isOhlcv(cached)) return cached;

    const tokenRows = parseOhlcvList(
      await this.getCached(this.ohlcvUrl(address, timeframe, capped, "token"), this.config.ohlcvCacheTtlMs),
    );
    if (tokenRows.length === 0) {
      throw new MarketDataError("Pair-price candles were not returned for this pool");
    }
    let usdRows: ParsedCandle[] = [];
    try {
      usdRows = parseOhlcvList(
        await this.getCached(this.ohlcvUrl(address, timeframe, capped, "usd"), this.config.ohlcvCacheTtlMs),
      );
    } catch {
      usdRows = [];
    }
    const series = mergeCandles(address, timeframe, tokenRows, usdRows, this.dataSource);
    this.cache.set(cacheKey, series, this.config.ohlcvCacheTtlMs);
    return series;
  }

  private get dataSource(): DataSource {
    return dataSourceForTier(this.config.tier);
  }

  private async searchPools(query: string): Promise<ParsedPoolDraft[]> {
    const url = this.url("/search/pools", { query, network: "solana", page: "1" });
    return this.readPools(url);
  }

  private async tokenPools(tokenAddress: string): Promise<ParsedPoolDraft[]> {
    const url = this.url(`/networks/solana/tokens/${encodeURIComponent(tokenAddress)}/pools`, { page: "1" });
    return this.readPools(url);
  }

  private async readPools(url: string): Promise<ParsedPoolDraft[]> {
    const payload = await this.getCached(url, this.config.searchCacheTtlMs);
    const drafts: ParsedPoolDraft[] = [];
    for (const resource of extractResources(payload)) {
      const id = typeof resource === "object" && resource && "id" in resource ? String(resource.id) : "";
      if (id && !id.startsWith("solana_")) continue;
      const draft = parsePoolResource(resource);
      if (draft) drafts.push(draft);
    }
    return drafts;
  }

  private sameStockSnapshots(drafts: ParsedPoolDraft[], root: string): PoolSnapshot[] {
    const fetchedAt = new Date(this.now()).toISOString();
    const pools: PoolSnapshot[] = [];
    for (const draft of drafts) {
      const snapshot = toSnapshot(draft, this.dataSource, fetchedAt);
      if (snapshot && snapshot.rootSymbol === root) pools.push(snapshot);
    }
    return pools;
  }

  private ohlcvUrl(address: string, timeframe: Timeframe, limit: number, currency: "token" | "usd"): string {
    return this.url(`/networks/solana/pools/${encodeURIComponent(address)}/ohlcv/${timeframe}`, {
      aggregate: "1",
      limit: String(limit),
      currency,
      token: "base",
    });
  }

  private url(pathname: string, query?: Record<string, string>): string {
    const url = new URL(pathname.replace(/^\//, ""), `${this.config.baseUrl}/`);
    if (query) {
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    }
    return url.toString();
  }

  private async getCached(url: string, ttlMs: number): Promise<unknown> {
    const hit = this.cache.get(url);
    if (hit !== undefined) return hit;
    const payload = await this.schedule(() => fetchJson(url, authHeaders(this.config), this.fetchDeps));
    this.cache.set(url, payload, ttlMs);
    return payload;
  }

  private schedule<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.tail.then(async () => {
      const wait = Math.max(0, this.queue.nextAt - this.now());
      this.queue.nextAt = Math.max(this.queue.nextAt, this.now()) + this.config.minIntervalMs;
      if (wait > 0) {
        const sleepFn = this.fetchDeps.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
        await sleepFn(wait);
      }
      return task();
    });
    this.queue.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export function createMarketData(env: NodeJS.ProcessEnv = process.env): GeckoTerminalClient {
  return new GeckoTerminalClient({ config: loadConfig(env) });
}

function coversFocusVenues(pools: PoolSnapshot[]): boolean {
  const families = new Set(pools.map((pool) => pool.dexFamily));
  return families.has("raydium_clmm") && families.has("meteora_dlmm") && families.has("orca_whirlpool");
}

function familyMints(drafts: ParsedPoolDraft[], root: string): string[] {
  const mints: string[] = [];
  const seen = new Set<string>();
  const push = (symbol: string, address: string): void => {
    if (!address || seen.has(address)) return;
    if (!symbolInFamily(symbol, root)) return;
    seen.add(address);
    mints.push(address);
  };
  for (const draft of drafts) {
    push(draft.baseSymbol, draft.baseAddress);
    push(draft.quoteSymbol, draft.quoteAddress);
  }
  return mints;
}

function byVolumeDesc(a: PoolSnapshot, b: PoolSnapshot): number {
  return (b.volume24hUsd ?? -1) - (a.volume24hUsd ?? -1);
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function mergeCandles(
  poolAddress: string,
  timeframe: Timeframe,
  tokenRows: ParsedCandle[],
  usdRows: ParsedCandle[],
  dataSource: DataSource,
): OhlcvSeries {
  const usdVolume = new Map(usdRows.map((row) => [row.timestamp, row.volume]));
  const usdHits = tokenRows.filter((row) => usdVolume.has(row.timestamp)).length;
  const volumeBasis: OhlcvSeries["volumeBasis"] = usdHits >= tokenRows.length / 2 ? "usd" : "token";
  const candles = tokenRows
    .map((row) => ({
      timestamp: row.timestamp,
      open: row.open,
      high: Math.max(row.high, row.low),
      low: Math.min(row.high, row.low),
      close: row.close,
      volume: volumeBasis === "usd" ? (usdVolume.get(row.timestamp) ?? 0) : row.volume,
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
  return { dataSource, poolAddress, timeframe, priceBasis: "pair", volumeBasis, candles };
}

function isPoolList(value: unknown): value is PoolListResult {
  return typeof value === "object" && value !== null && "pools" in value && Array.isArray(value.pools);
}

function isOhlcv(value: unknown): value is OhlcvSeries {
  return typeof value === "object" && value !== null && "candles" in value && Array.isArray(value.candles);
}
