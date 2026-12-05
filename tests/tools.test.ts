import { describe, expect, it } from "vitest";
import { FixtureMarketData } from "../src/data/fixtures.js";
import { invokeTool, toolNames } from "../src/mcp/tools.js";
import type { ToolDeps } from "../src/mcp/tools.js";

const now = () => new Date("2026-12-03T15:00:00.000Z");

function deps(): ToolDeps {
  return {
    client: new FixtureMarketData("NVDA"),
    now,
    sofinance: {
      async callTool() {
        throw new Error("SoFinance bridge was not part of this call");
      },
    },
  };
}

describe("MCP tool handlers", () => {
  it("keeps the five CoinGecko tools first", () => {
    expect(toolNames().slice(0, 5)).toEqual([
      "list_rwa_stock_pools",
      "compare_dex_orderflow",
      "optimize_lp_range",
      "prepare_sofinance_handoff",
      "get_us_market_session",
    ]);
    expect(toolNames()).toHaveLength(16);
  });

  it("lists fixture pools with an explicit fixture label", async () => {
    const output = await invokeTool("list_rwa_stock_pools", { symbol: "NVDA", limit: 3 }, deps());
    expect(output.ok).toBe(true);
    const data = output.data as { dataSource: string; pools: unknown[]; note: string; disclaimer: string };
    expect(data.dataSource).toBe("fixture");
    expect(data.note).toContain("FIXTURE DATA");
    expect(data.pools).toHaveLength(3);
    expect(data.disclaimer).toBe("Estimates are based on past data");
  });

  it("optimizes a flat fixture path to Tight and builds a handoff", async () => {
    const optimized = await invokeTool("optimize_lp_range", { symbol: "NVDA" }, deps());
    expect(optimized.ok).toBe(true);
    const data = optimized.data as {
      optimization: { recommendation: { id: string; lowerPrice: number; upperPrice: number; widthPct: number; rationale: string } };
      pool: { poolAddress: string; dexId: string; dexLabel: string; rootSymbol: string; name: string };
    };
    expect(data.optimization.recommendation.id).toBe("tight");
    const link = await invokeTool(
      "prepare_sofinance_handoff",
      {
        symbol: data.pool.rootSymbol,
        poolAddress: data.pool.poolAddress,
        dexId: data.pool.dexId,
        dexLabel: data.pool.dexLabel,
        poolName: data.pool.name,
        lowerPrice: data.optimization.recommendation.lowerPrice,
        upperPrice: data.optimization.recommendation.upperPrice,
        rangeWidthPct: data.optimization.recommendation.widthPct,
        session: "regular",
        rationale: data.optimization.recommendation.rationale,
      },
      deps(),
    );
    expect(link.ok).toBe(true);
    const handoff = link.data as { deepLink: string };
    expect(handoff.deepLink.startsWith("https://sofinancelab.xyz/app?")).toBe(true);
  });

  it("reports the regular session for a winter morning timestamp", async () => {
    const output = await invokeTool("get_us_market_session", { at: "2026-12-03T15:00:00.000Z" }, deps());
    expect(output.ok).toBe(true);
    expect((output.data as { session: string }).session).toBe("regular");
  });

  it("returns a clean error when the ticker is missing", async () => {
    const output = await invokeTool("list_rwa_stock_pools", {}, deps());
    expect(output.ok).toBe(false);
    expect(output.summary.length).toBeGreaterThan(0);
  });
});
