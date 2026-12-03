import { describe, expect, it } from "vitest";
import { GeckoTerminalClient } from "../src/data/client.js";
import type { AppConfig } from "../src/config.js";
import { loadConfig } from "../src/config.js";

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    tier: "public",
    baseUrl: "https://api.geckoterminal.com/api/v2",
    minIntervalMs: 0,
    searchCacheTtlMs: 60_000,
    ohlcvCacheTtlMs: 60_000,
    userAgent: "SoFinance-test",
    ...overrides,
  };
}

function resource(opts: {
  address: string;
  name: string;
  dex: string;
  base: string;
  quote: string;
  price: number;
  volume: number;
  tvl: number;
  fee?: number | null;
}) {
  return {
    id: `solana_${opts.address}`,
    type: "pool",
    attributes: {
      address: opts.address,
      name: opts.name,
      base_token_price_quote_token: String(opts.price),
      reserve_in_usd: String(opts.tvl),
      volume_usd: { h24: String(opts.volume) },
      pool_fee_percentage: opts.fee ?? null,
      price_change_percentage: { h24: "-0.4" },
    },
    relationships: {
      base_token: { data: { id: `solana_${opts.base}`, type: "token" } },
      quote_token: { data: { id: `solana_${opts.quote}`, type: "token" } },
      dex: { data: { id: opts.dex, type: "dex" } },
    },
  };
}

const usdcPool = resource({
  address: "UsdcPool111111111111111111111111111111",
  name: "NVDAx / USDC",
  dex: "raydium-clmm",
  base: "MintNVDAx11111111111111111111111111111",
  quote: "MintUSDC111111111111111111111111111111",
  price: 180,
  volume: 9_000_000,
  tvl: 2_000_000,
});

const sameStock = resource({
  address: "NvdaPool111111111111111111111111111111",
  name: "NVDA / NVDAx",
  dex: "meteora",
  base: "MintNVDA111111111111111111111111111111",
  quote: "MintNVDAx11111111111111111111111111111",
  price: 1.004,
  volume: 250_000,
  tvl: 80_000,
});

function routes(url: string): unknown {
  if (url.includes("/ohlcv/")) {
    const currency = new URL(url).searchParams.get("currency");
    const volume = currency === "usd" ? 4_000 : 12;
    const close = currency === "usd" ? 180 : 1.001;
    return { data: { attributes: { ohlcv_list: [[1_796_306_400, close, close, close, close, volume]] } } };
  }
  if (url.includes("/tokens/")) {
    return { data: [usdcPool, sameStock] };
  }
  return { data: [usdcPool] };
}

describe("GeckoTerminal client", () => {
  it("uses the public host, drops stablecoin pairs, and caches the list", async () => {
    const calls: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(url);
      const headers = init?.headers as Record<string, string>;
      expect(headers["x-cg-demo-api-key"]).toBeUndefined();
      expect(headers["x-cg-pro-api-key"]).toBeUndefined();
      expect(headers["User-Agent"]).toBe("SoFinance-test");
      return new Response(JSON.stringify(routes(url)), { status: 200 });
    };
    const client = new GeckoTerminalClient({ config: config(), fetchFn, sleepFn: async () => undefined, now: () => 1_700_000_000_000 });
    const first = await client.listSameStockPools("NVDA", 5);
    expect(calls[0]).toContain("api.geckoterminal.com/api/v2/search/pools");
    expect(first.dataSource).toBe("geckoterminal");
    expect(first.pools).toHaveLength(1);
    expect(first.pools[0]?.name).toBe("NVDA / NVDAx");
    expect(first.pools[0]?.dexLabel).toBe("Meteora DLMM");
    expect(first.pools[0]?.spreadVsParity).toBeCloseTo(0.004, 6);
    expect(first.note).not.toMatch(/live market/i);
    const after = calls.length;
    const second = await client.listSameStockPools("NVDA", 5);
    expect(second.pools).toHaveLength(1);
    expect(calls.length).toBe(after);
  });

  it("sends the Demo or Pro key header on the matching host", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), headers: init?.headers as Record<string, string> });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };
    const demo = new GeckoTerminalClient({
      config: config({ tier: "demo", apiKey: "demo-key", baseUrl: "https://api.coingecko.com/api/v3/onchain" }),
      fetchFn,
      sleepFn: async () => undefined,
    });
    await demo.listSameStockPools("SPCX");
    expect(seen[0]?.url).toContain("api.coingecko.com/api/v3/onchain/search/pools");
    expect(seen[0]?.headers["x-cg-demo-api-key"]).toBe("demo-key");

    seen.length = 0;
    const pro = new GeckoTerminalClient({
      config: config({ tier: "pro", apiKey: "pro-key", baseUrl: "https://pro-api.coingecko.com/api/v3/onchain" }),
      fetchFn,
      sleepFn: async () => undefined,
    });
    await pro.listSameStockPools("ANT");
    expect(seen[0]?.url).toContain("pro-api.coingecko.com/api/v3/onchain/search/pools");
    expect(seen[0]?.headers["x-cg-pro-api-key"]).toBe("pro-key");
  });

  it("merges pair-price candles with USD volume", async () => {
    const fetchFn: typeof fetch = async (input) => new Response(JSON.stringify(routes(String(input))), { status: 200 });
    const client = new GeckoTerminalClient({ config: config(), fetchFn, sleepFn: async () => undefined });
    const series = await client.getOhlcv("NvdaPool111111111111111111111111111111", "hour", 24);
    expect(series.priceBasis).toBe("pair");
    expect(series.volumeBasis).toBe("usd");
    expect(series.candles[0]?.close).toBeCloseTo(1.001, 6);
    expect(series.candles[0]?.volume).toBe(4000);
    expect(series.dataSource).toBe("geckoterminal");
  });

  it("resolves tier from the environment", () => {
    expect(loadConfig({}).tier).toBe("public");
    expect(loadConfig({ COINGECKO_API_KEY: "k" }).tier).toBe("demo");
    expect(loadConfig({ COINGECKO_API_KEY: "k", COINGECKO_API_TIER: "pro" }).tier).toBe("pro");
    expect(loadConfig({ COINGECKO_API_KEY: "k", COINGECKO_API_TIER: "public" }).tier).toBe("public");
  });
});
