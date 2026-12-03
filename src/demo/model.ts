import { FEE_DISCLAIMER } from "../constants.js";
import { KNOWN_ROOTS } from "../data/symbols.js";
import type { HandoffResult } from "../engine/handoff.js";
import type { OptimizationResult } from "../engine/optimizer.js";
import type { OrderflowReport } from "../engine/orderflow.js";
import type { SessionSnapshot } from "../engine/session.js";
import type { ToolDeps } from "../mcp/tools.js";
import type { PoolListResult, PoolSnapshot } from "../types.js";
import { composeAnswer } from "./format.js";

export interface AgentDeps extends ToolDeps {
  env: NodeJS.ProcessEnv;
}

export interface AgentStep {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  summary: string;
  data: unknown;
}

export interface AgentView {
  session: SessionSnapshot | null;
  pools: PoolListResult | null;
  orderflow: OrderflowReport | null;
  optimization: OptimizationResult | null;
  pool: PoolSnapshot | null;
  handoff: HandoffResult | null;
}

export interface AgentResult {
  mode: "builtin" | "openai" | "anthropic";
  answer: string;
  disclaimer: typeof FEE_DISCLAIMER;
  steps: AgentStep[];
  view: AgentView;
  handoffUrl: string | null;
}

export type AgentEvent =
  | { type: "status"; text: string }
  | { type: "step"; step: AgentStep }
  | { type: "done"; result: AgentResult }
  | { type: "error"; message: string };

export type Emit = (event: AgentEvent) => void;

const STOPWORDS = new Set([
  "US",
  "NYSE",
  "LP",
  "DEX",
  "API",
  "SOL",
  "ETF",
  "RWA",
  "CLMM",
  "DLMM",
  "FOR",
  "AND",
  "THE",
  "VS",
  "NOW",
  "FEE",
  "FEES",
  "USD",
  "USDC",
  "WHAT",
  "LIST",
  "RANGE",
]);

export function extractSymbol(message: string): string | null {
  const known = [...KNOWN_ROOTS].sort((a, b) => b.length - a.length);
  for (const root of known) {
    if (new RegExp(`\\b${root}x?\\b`, "i").test(message)) return root;
  }
  const xStock = /\b([A-Za-z]{1,6})x\b/.exec(message);
  const xRoot = xStock?.[1];
  if (xRoot) return xRoot.toUpperCase();
  for (const token of message.match(/\b[A-Z]{2,5}\b/g) ?? []) {
    if (!STOPWORDS.has(token)) return token;
  }
  return null;
}

export function sessionOnly(message: string, symbol: string | null): boolean {
  if (symbol) return false;
  return /\b(session|nyse|market hours|market open|market closed)\b/i.test(message);
}

export function emptyView(): AgentView {
  return { session: null, pools: null, orderflow: null, optimization: null, pool: null, handoff: null };
}

export function absorbStep(view: AgentView, step: AgentStep): void {
  if (!step.ok) return;
  const data = step.data;
  if (step.tool === "get_us_market_session") view.session = data as SessionSnapshot;
  if (step.tool === "list_rwa_stock_pools") view.pools = data as PoolListResult;
  if (step.tool === "compare_dex_orderflow") view.orderflow = data as OrderflowReport;
  if (step.tool === "optimize_lp_range") {
    const payload = data as { pool?: PoolSnapshot; optimization?: OptimizationResult };
    view.pool = payload.pool ?? view.pool;
    view.optimization = payload.optimization ?? view.optimization;
  }
  if (step.tool === "prepare_sofinance_handoff") {
    const payload = data as HandoffResult & { pool?: PoolSnapshot; optimization?: OptimizationResult };
    view.handoff = payload;
    if (payload.pool) view.pool = payload.pool;
    if (payload.optimization) view.optimization = payload.optimization;
  }
}

export function resolveProvider(env: NodeJS.ProcessEnv): "openai" | "anthropic" | null {
  const forced = env.LLM_PROVIDER?.trim().toLowerCase();
  if (forced === "builtin" || forced === "none") return null;
  if (forced === "openai" && env.OPENAI_API_KEY?.trim()) return "openai";
  if (forced === "anthropic" && env.ANTHROPIC_API_KEY?.trim()) return "anthropic";
  if (env.OPENAI_API_KEY?.trim()) return "openai";
  if (env.ANTHROPIC_API_KEY?.trim()) return "anthropic";
  return null;
}

export function finish(
  mode: AgentResult["mode"],
  steps: AgentStep[],
  view: AgentView,
  modeNote?: string,
  ask?: string | null,
): AgentResult {
  const answer = composeAnswer({
    ...(modeNote ? { modeNote } : {}),
    symbol: view.pools?.root ?? view.orderflow?.root ?? null,
    session: view.session,
    pools: view.pools,
    orderflow: view.orderflow,
    optimization: view.optimization,
    poolName: view.pool?.name ?? null,
    handoff: view.handoff,
    ask: ask ?? null,
  });
  return {
    mode,
    answer,
    disclaimer: FEE_DISCLAIMER,
    steps,
    view,
    handoffUrl: view.handoff?.deepLink ?? null,
  };
}
