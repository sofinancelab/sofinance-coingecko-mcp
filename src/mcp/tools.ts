import { z, type ZodRawShape } from "zod";
import { FEE_DISCLAIMER } from "../constants.js";
import { MarketDataError } from "../errors.js";
import { buildHandoff } from "../engine/handoff.js";
import { compareOrderflow, type OrderflowReport } from "../engine/orderflow.js";
import { optimizeRanges, type OptimizationResult } from "../engine/optimizer.js";
import { sessionSnapshot, type SessionSnapshot } from "../engine/session.js";
import { LIFECYCLE_SPECS, runLifecycle, summarizeLifecycle } from "./lifecycle.js";
import { fillWithdrawStage, outputMode, presentAsync, presentError } from "./present.js";
import type { SoFinanceRpc } from "../sofinance/client.js";
import type { MarketData, PoolListResult, PoolSnapshot, Timeframe } from "../types.js";

export interface ToolDeps {
  client: MarketData;
  now: () => Date;
  sofinance: SoFinanceRpc;
}

export interface ToolOutput {
  ok: boolean;
  summary: string;
  text: string;
  data: unknown;
}

const symbolField = z
  .string()
  .min(1)
  .max(16)
  .describe("Root ticker or xStock ticker, such as NVDA, NVDAx, SPCX, ANT, SPY, or TSLA");

const poolField = z.string().min(32).max(44).describe("Solana pool address");

export const listShape = {
  symbol: symbolField,
  limit: z.number().int().min(1).max(25).optional().describe("Maximum pools to return"),
} satisfies ZodRawShape;

export const compareShape = {
  symbol: symbolField,
} satisfies ZodRawShape;

export const optimizeShape = {
  symbol: symbolField.optional(),
  poolAddress: poolField.optional().describe("Optimize this pool. Otherwise the leading same-stock pool for symbol is used."),
  timeframe: z.enum(["hour", "day"]).optional().describe("Candle size. Defaults to hour."),
  limit: z.number().int().min(10).max(1000).optional().describe("Number of candles. Defaults to 168 hours or 90 days."),
} satisfies ZodRawShape;

export const handoffShape = {
  symbol: symbolField.optional(),
  poolAddress: poolField.optional(),
  dexId: z.string().min(1).max(64).optional(),
  dexLabel: z.string().min(1).max(64).optional(),
  poolName: z.string().min(1).max(80).optional(),
  lowerPrice: z.number().positive().optional(),
  upperPrice: z.number().positive().optional(),
  rangeWidthPct: z.number().positive().optional(),
  session: z.enum(["regular", "extended", "overnight_closed", "weekend_closed"]).optional(),
  rationale: z.string().min(1).max(2000).optional(),
} satisfies ZodRawShape;

export const sessionShape = {
  at: z.string().datetime({ offset: true }).optional().describe("ISO timestamp. Defaults to now."),
} satisfies ZodRawShape;

export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  shape: ZodRawShape;
  parameters: Record<string, unknown>;
  annotations?: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
}

const objectSchema = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: "list_rwa_stock_pools",
    title: "List same-stock RWA pools",
    description:
      "Discover Solana same-stock RWA pools (root ticker paired with its xStock, such as NVDA/NVDAx or SPCX/SPCXx) and return CoinGecko/GeckoTerminal snapshots: price, spread versus parity, depth, 24h volume, fee tier, and venue.",
    shape: listShape,
    parameters: objectSchema(
      {
        symbol: { type: "string", description: "Root ticker or xStock ticker, such as NVDA, NVDAx, SPCX, ANT, SPY, or TSLA" },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Maximum pools to return" },
      },
      ["symbol"],
    ),
  },
  {
    name: "compare_dex_orderflow",
    title: "Compare DEX orderflow",
    description:
      "Compare Raydium CLMM, Meteora DLMM, and Orca Whirlpool pools for one same-stock pair. Ranks depth, 24h volume, volume share, turnover, and fee efficiency, and names the pool that is winning Jupiter and Titan orderflow.",
    shape: compareShape,
    parameters: objectSchema(
      {
        symbol: { type: "string", description: "Root ticker or xStock ticker" },
      },
      ["symbol"],
    ),
  },
  {
    name: "optimize_lp_range",
    title: "Optimize LP range",
    description:
      "Run 24/7 US market-hours historical fee-data range optimization on a Solana same-stock pool. Returns Tight, Balanced, and Wide coverage, relative fee capture efficiency, and a session-aware recommendation.",
    shape: optimizeShape,
    parameters: objectSchema(
      {
        symbol: { type: "string" },
        poolAddress: { type: "string" },
        timeframe: { type: "string", enum: ["hour", "day"] },
        limit: { type: "integer", minimum: 10, maximum: 1000 },
      },
      [],
    ),
  },
  {
    name: "prepare_sofinance_handoff",
    title: "Prepare SoFinance handoff",
    description:
      "Build a non-custodial SoFinance open-position link and unsigned parameters (pool, venue, lower and upper price, width, session). The user reviews and signs in their own wallet. This tool never accepts private keys.",
    shape: handoffShape,
    parameters: objectSchema(
      {
        symbol: { type: "string" },
        poolAddress: { type: "string" },
        dexId: { type: "string" },
        dexLabel: { type: "string" },
        poolName: { type: "string" },
        lowerPrice: { type: "number" },
        upperPrice: { type: "number" },
        rangeWidthPct: { type: "number" },
        session: { type: "string", enum: ["regular", "extended", "overnight_closed", "weekend_closed"] },
        rationale: { type: "string" },
      },
      [],
    ),
  },
  {
    name: "get_us_market_session",
    title: "US market session",
    description:
      "Return the current NYSE session (regular, extended, overnight_closed, or weekend_closed) in America/New_York, plus the session clock and the next boundary.",
    shape: sessionShape,
    parameters: objectSchema(
      {
        at: { type: "string", description: "ISO timestamp. Defaults to now." },
      },
      [],
    ),
  },
  ...LIFECYCLE_SPECS,
];

export async function invokeTool(name: string, args: unknown, deps: ToolDeps): Promise<ToolOutput> {
  try {
    if (outputMode() === "concise") args = fillWithdrawStage(name, args ?? {});
    const data = await dispatch(name, args ?? {}, deps);
    const summary = summarize(name, data);
    const text =
      outputMode() === "concise"
        ? await presentAsync(name, args ?? {}, data, process.env.SOFINANCE_PREPARED_DIR ?? null)
        : JSON.stringify(data, null, 2);
    return { ok: true, summary, text, data };
  } catch (error) {
    const message = error instanceof z.ZodError ? formatZod(error) : error instanceof Error ? error.message : "Tool failed";
    const data = { disclaimer: FEE_DISCLAIMER, error: message };
    const text = outputMode() === "concise" ? presentError(message) : JSON.stringify(data, null, 2);
    return { ok: false, summary: message, text, data };
  }
}

async function dispatch(name: string, args: unknown, deps: ToolDeps): Promise<unknown> {
  switch (name) {
    case "list_rwa_stock_pools":
      return listPools(args, deps);
    case "compare_dex_orderflow":
      return compare(args, deps);
    case "optimize_lp_range":
      return optimize(args, deps);
    case "prepare_sofinance_handoff":
      return handoff(args, deps);
    case "get_us_market_session":
      return session(args, deps);
    default:
      return runLifecycle(name, args, deps);
  }
}

async function listPools(args: unknown, deps: ToolDeps): Promise<PoolListResult & { disclaimer: typeof FEE_DISCLAIMER }> {
  const parsed = z.object(listShape).parse(args);
  const result = await deps.client.listSameStockPools(parsed.symbol, parsed.limit ?? 12);
  return { disclaimer: FEE_DISCLAIMER, ...result };
}

async function compare(args: unknown, deps: ToolDeps): Promise<OrderflowReport & { poolsScanned: number; note: string }> {
  const parsed = z.object(compareShape).parse(args);
  const list = await deps.client.listSameStockPools(parsed.symbol, 12);
  const report = compareOrderflow(list.symbol, list.root, list.pools);
  return { ...report, poolsScanned: list.scanned, note: list.note };
}

interface OptimizePayload {
  disclaimer: typeof FEE_DISCLAIMER;
  pool: PoolSnapshot;
  candleCount: number;
  timeframe: Timeframe;
  priceBasis: "pair";
  volumeBasis: "usd" | "token";
  optimization: OptimizationResult;
}

async function optimize(args: unknown, deps: ToolDeps): Promise<OptimizePayload> {
  const parsed = z.object(optimizeShape).parse(args);
  const pool = await resolvePool(parsed.symbol, parsed.poolAddress, deps);
  const timeframe = parsed.timeframe ?? "hour";
  const limit = parsed.limit ?? (timeframe === "hour" ? 168 : 90);
  const series = await deps.client.getOhlcv(pool.poolAddress, timeframe, limit);
  const optimization = optimizeRanges({
    candles: series.candles,
    spotPrice: pool.price,
    now: deps.now(),
    timeframe: series.timeframe,
    poolAddress: pool.poolAddress,
    dataSource: series.dataSource,
    volumeBasis: series.volumeBasis,
  });
  if (!optimization.recommendation) {
    throw new MarketDataError("Historical fee-data range optimization had no usable candles");
  }
  return {
    disclaimer: FEE_DISCLAIMER,
    pool,
    candleCount: series.candles.length,
    timeframe: series.timeframe,
    priceBasis: series.priceBasis,
    volumeBasis: series.volumeBasis,
    optimization,
  };
}

async function handoff(args: unknown, deps: ToolDeps): Promise<unknown> {
  const parsed = z.object(handoffShape).parse(args);
  if (
    parsed.poolAddress &&
    parsed.dexId &&
    parsed.dexLabel &&
    parsed.symbol &&
    parsed.lowerPrice !== undefined &&
    parsed.upperPrice !== undefined &&
    parsed.rangeWidthPct !== undefined
  ) {
    return buildHandoff({
      poolAddress: parsed.poolAddress,
      dexId: parsed.dexId,
      dexLabel: parsed.dexLabel,
      symbol: parsed.symbol,
      ...(parsed.poolName ? { poolName: parsed.poolName } : {}),
      lowerPrice: parsed.lowerPrice,
      upperPrice: parsed.upperPrice,
      rangeWidthPct: parsed.rangeWidthPct,
      session: parsed.session ?? sessionSnapshot(deps.now()).session,
      rationale: parsed.rationale ?? `Unsigned range for local wallet review. ${FEE_DISCLAIMER}`,
    });
  }
  const optimized = await optimize(
    {
      ...(parsed.symbol ? { symbol: parsed.symbol } : {}),
      ...(parsed.poolAddress ? { poolAddress: parsed.poolAddress } : {}),
    },
    deps,
  );
  const recommendation = optimized.optimization.recommendation;
  if (!recommendation) throw new MarketDataError("No range recommendation to hand off");
  return {
    ...buildHandoff({
      poolAddress: optimized.pool.poolAddress,
      dexId: optimized.pool.dexId,
      dexLabel: optimized.pool.dexLabel,
      symbol: parsed.symbol ?? optimized.pool.rootSymbol,
      poolName: optimized.pool.name,
      lowerPrice: recommendation.lowerPrice,
      upperPrice: recommendation.upperPrice,
      rangeWidthPct: recommendation.widthPct,
      session: optimized.optimization.currentSession,
      rationale: recommendation.rationale,
    }),
    pool: optimized.pool,
    optimization: optimized.optimization,
  };
}

async function session(args: unknown, deps: ToolDeps): Promise<SessionSnapshot & { disclaimer: typeof FEE_DISCLAIMER }> {
  const parsed = z.object(sessionShape).parse(args);
  const at = parsed.at ? new Date(parsed.at) : deps.now();
  if (Number.isNaN(at.getTime())) throw new Error("Timestamp is not valid");
  return { disclaimer: FEE_DISCLAIMER, ...sessionSnapshot(at) };
}

async function resolvePool(symbol: string | undefined, poolAddress: string | undefined, deps: ToolDeps): Promise<PoolSnapshot> {
  if (poolAddress) {
    const pool = await deps.client.getPool(poolAddress);
    if (!pool) throw new MarketDataError("Pool was not found, or it is not a same-stock pair");
    return pool;
  }
  if (!symbol) throw new Error("Provide a symbol or a pool address");
  const list = await deps.client.listSameStockPools(symbol, 12);
  if (list.pools.length === 0) throw new MarketDataError(list.note);
  const report = compareOrderflow(list.symbol, list.root, list.pools);
  const chosen = report.focusedWinner ?? report.winner;
  const pool = list.pools.find((item) => item.poolAddress === chosen?.poolAddress) ?? list.pools[0];
  if (!pool) throw new MarketDataError(list.note);
  return pool;
}

function summarize(name: string, data: unknown): string {
  const record = asRecord(data);
  if (name === "list_rwa_stock_pools") {
    const pools = Array.isArray(record.pools) ? record.pools.length : 0;
    return pools > 0 ? `Found ${pools} same-stock pools for ${String(record.root ?? record.symbol)}` : String(record.note ?? "No same-stock pools");
  }
  if (name === "compare_dex_orderflow") {
    const winner = asRecord(record.winner);
    if (!winner.poolAddress) return "No pools to rank";
    return `${String(winner.dexLabel)} leads 24h volume share ${(Number(winner.volumeShare) * 100).toFixed(1)}%`;
  }
  if (name === "optimize_lp_range") {
    const optimization = asRecord(record.optimization);
    const recommendation = asRecord(optimization.recommendation);
    return `${String(recommendation.label ?? "Range")} ${Number(recommendation.lowerPrice).toFixed(4)}–${Number(recommendation.upperPrice).toFixed(4)}`;
  }
  if (name === "prepare_sofinance_handoff") {
    return typeof record.deepLink === "string" ? record.deepLink : "Handoff ready";
  }
  if (name === "get_us_market_session") return String(record.label ?? "Session");
  return summarizeLifecycle(name, data) ?? name;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function formatZod(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
}

export function toolNames(): string[] {
  return TOOL_SPECS.map((spec) => spec.name);
}
