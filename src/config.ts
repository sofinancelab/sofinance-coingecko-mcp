import { USER_AGENT } from "./constants.js";
import type { ApiTier } from "./types.js";

export interface AppConfig {
  apiKey?: string;
  tier: ApiTier;
  baseUrl: string;
  minIntervalMs: number;
  searchCacheTtlMs: number;
  ohlcvCacheTtlMs: number;
  userAgent: string;
}

const PUBLIC_BASE = "https://api.geckoterminal.com/api/v2";
const DEMO_BASE = "https://api.coingecko.com/api/v3/onchain";
const PRO_BASE = "https://pro-api.coingecko.com/api/v3/onchain";

function blankToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function readPositiveInt(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return undefined;
  return n;
}

export function resolveTier(raw: string | undefined, apiKey: string | undefined): ApiTier {
  const tier = raw?.trim().toLowerCase();
  if (tier === "pro" || tier === "demo" || tier === "public") return tier;
  return apiKey ? "demo" : "public";
}

export function defaultBaseUrl(tier: ApiTier): string {
  if (tier === "pro") return PRO_BASE;
  if (tier === "demo") return DEMO_BASE;
  return PUBLIC_BASE;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const apiKey = blankToUndefined(env.COINGECKO_API_KEY);
  const tier = resolveTier(env.COINGECKO_API_TIER, apiKey);
  const baseUrl = (blankToUndefined(env.COINGECKO_BASE_URL) ?? defaultBaseUrl(tier)).replace(/\/+$/, "");
  const minIntervalMs = readPositiveInt(env.SOFINANCE_MIN_INTERVAL_MS) ?? (tier === "public" ? 400 : 150);
  const config: AppConfig = {
    tier,
    baseUrl,
    minIntervalMs,
    searchCacheTtlMs: 60_000,
    ohlcvCacheTtlMs: 180_000,
    userAgent: USER_AGENT,
  };
  if (apiKey) config.apiKey = apiKey;
  return config;
}

export function authHeaders(config: AppConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": config.userAgent,
  };
  if (config.tier === "pro") {
    if (!config.apiKey) {
      throw new Error("COINGECKO_API_TIER=pro requires COINGECKO_API_KEY");
    }
    headers["x-cg-pro-api-key"] = config.apiKey;
  } else if (config.tier === "demo") {
    if (!config.apiKey) {
      throw new Error("COINGECKO_API_TIER=demo requires COINGECKO_API_KEY");
    }
    headers["x-cg-demo-api-key"] = config.apiKey;
  }
  return headers;
}

export function sourceLabel(config: AppConfig): string {
  if (config.tier === "pro") return "CoinGecko Pro";
  if (config.tier === "demo") return "CoinGecko Demo";
  return "GeckoTerminal public";
}

export function dataSourceForTier(tier: ApiTier): "geckoterminal" | "coingecko" {
  return tier === "public" ? "geckoterminal" : "coingecko";
}
