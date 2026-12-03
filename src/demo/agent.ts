import { invokeTool } from "../mcp/tools.js";
import { runLlm } from "./llm.js";
import {
  absorbStep,
  emptyView,
  extractSymbol,
  finish,
  resolveProvider,
  sessionOnly,
  type AgentDeps,
  type AgentResult,
  type AgentStep,
  type Emit,
} from "./model.js";

export type { AgentDeps, AgentEvent, AgentResult, AgentStep, AgentView, Emit } from "./model.js";
export { extractSymbol, resolveProvider, sessionOnly };

export interface RunOptions {
  emit?: Emit;
  modeNote?: string;
}

export async function runAgent(message: string, deps: AgentDeps, emit?: Emit): Promise<AgentResult> {
  const provider = resolveProvider(deps.env);
  if (provider) {
    try {
      return await runLlm(message, deps, provider, emit);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "model request failed";
      return runBuiltin(message, deps, {
        ...(emit ? { emit } : {}),
        modeNote: `Model request failed (${reason}). The built-in planner ran the tools instead.`,
      });
    }
  }
  return runBuiltin(message, deps, emit ? { emit } : {});
}

export async function runBuiltin(message: string, deps: AgentDeps, options: RunOptions = {}): Promise<AgentResult> {
  const emit = options.emit ?? (() => undefined);
  const modeNote = options.modeNote;
  const symbol = extractSymbol(message);
  const steps: AgentStep[] = [];
  const view = emptyView();
  emit({ type: "status", text: modeNote ? "Built-in planner (fallback)" : "Built-in planner" });

  const call = async (tool: string, args: Record<string, unknown>): Promise<AgentStep> => {
    const output = await invokeTool(tool, args, deps);
    const step: AgentStep = { tool, args, ok: output.ok, summary: output.summary, data: output.data };
    steps.push(step);
    absorbStep(view, step);
    emit({ type: "step", step });
    return step;
  };

  const done = (ask?: string | null): AgentResult => {
    const result = finish("builtin", steps, view, modeNote, ask ?? null);
    emit({ type: "done", result });
    return result;
  };

  if (!symbol && sessionOnly(message, symbol)) {
    await call("get_us_market_session", {});
    return done(null);
  }

  if (!symbol) {
    return done("Name a same-stock ticker such as SPCX, ANT, NVDA, SPY, or TSLA. Example: Optimize SPCX same-stock LP range right now.");
  }

  await call("get_us_market_session", {});
  const listStep = await call("list_rwa_stock_pools", { symbol });
  if (!listStep.ok || (view.pools?.pools.length ?? 0) === 0) return done(null);

  await call("compare_dex_orderflow", { symbol });
  const poolAddress = view.orderflow?.focusedWinner?.poolAddress ?? view.orderflow?.winner?.poolAddress;
  const optimizeStep = await call("optimize_lp_range", poolAddress ? { symbol, poolAddress } : { symbol });
  if (optimizeStep.ok && view.optimization?.recommendation && view.pool) {
    const recommendation = view.optimization.recommendation;
    await call("prepare_sofinance_handoff", {
      symbol: view.pool.rootSymbol,
      poolAddress: view.pool.poolAddress,
      dexId: view.pool.dexId,
      dexLabel: view.pool.dexLabel,
      poolName: view.pool.name,
      lowerPrice: recommendation.lowerPrice,
      upperPrice: recommendation.upperPrice,
      rangeWidthPct: recommendation.widthPct,
      session: view.optimization.currentSession,
      rationale: recommendation.rationale,
    });
  }
  return done(null);
}
