import { describe, expect, it } from "vitest";
import { FixtureMarketData } from "../src/data/fixtures.js";
import { runBuiltin, extractSymbol } from "../src/demo/agent.js";
import type { AgentResult } from "../src/demo/model.js";
import { assertNoBannedWords } from "./helpers.js";

const deps = {
  client: new FixtureMarketData("NVDA"),
  now: () => new Date("2026-12-03T15:00:00.000Z"),
  env: {},
};

async function collect(message: string): Promise<AgentResult> {
  return runBuiltin(message, deps);
}

describe("built-in desk planner", () => {
  it("reads tickers without grabbing venue names", () => {
    expect(extractSymbol("Optimize NVDA same-stock LP range right now")).toBe("NVDA");
    expect(extractSymbol("Compare Raydium vs Meteora vs Orca for SPY")).toBe("SPY");
    expect(extractSymbol("What US market session is active right now?")).toBeNull();
    expect(extractSymbol("Optimize SPCXx range")).toBe("SPCX");
  });

  it("runs the full tool chain on a range prompt", async () => {
    const result = await collect("Optimize NVDA same-stock LP range right now");
    expect(result.steps.map((step) => step.tool)).toEqual([
      "get_us_market_session",
      "list_rwa_stock_pools",
      "compare_dex_orderflow",
      "optimize_lp_range",
      "prepare_sofinance_handoff",
    ]);
    expect(result.steps.every((step) => step.ok)).toBe(true);
    expect(result.answer).toContain("FIXTURE DATA");
    expect(result.answer).toContain("Fees not guaranteed");
    expect(result.handoffUrl?.startsWith("https://sofinancelab.xyz/app?")).toBe(true);
    expect(result.view.optimization?.recommendation?.id).toBe("tight");
    expect(assertNoBannedWords(result.answer)).toBeNull();
    expect(JSON.stringify(result)).not.toContain("privateKey");
  });

  it("answers a session question with one tool", async () => {
    const result = await collect("What US market session is active right now?");
    expect(result.steps.map((step) => step.tool)).toEqual(["get_us_market_session"]);
    expect(result.answer).toContain("NYSE regular session");
    expect(result.handoffUrl).toBeNull();
  });

  it("asks for a ticker when the prompt has none", async () => {
    const result = await collect("hello there");
    expect(result.steps).toHaveLength(0);
    expect(result.answer).toContain("SPCX");
    expect(result.answer).toContain("Fees not guaranteed");
  });
});
