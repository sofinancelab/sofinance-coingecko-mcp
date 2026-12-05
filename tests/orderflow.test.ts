import { describe, expect, it } from "vitest";
import { fixturePools } from "../src/data/fixtures.js";
import { compareOrderflow } from "../src/engine/orderflow.js";
import type { PoolSnapshot } from "../src/types.js";

describe("cross-DEX orderflow", () => {
  it("ranks the highest-volume Raydium CLMM pool first", () => {
    const pools = fixturePools("NVDA");
    const report = compareOrderflow("NVDA", "NVDA", pools);
    expect(report.winner?.dexFamily).toBe("raydium_clmm");
    expect(report.focusedWinner?.poolAddress).toBe(report.winner?.poolAddress);
    expect(report.familyLeaders.map((pool) => pool.dexFamily)).toEqual(["raydium_clmm", "meteora_dlmm", "orca_whirlpool"]);
    const share = report.pools.reduce((sum, pool) => sum + pool.volumeShare, 0);
    expect(share).toBeCloseTo(1, 6);
    expect(report.explanation).toContain("Jupiter");
    expect(report.explanation).toContain("Titan");
    expect(report.pools[0]?.rank).toBe(1);
    expect(report.pools[0]?.turnover).toBeCloseTo(2, 6);
    const meteora = report.pools.find((pool) => pool.dexFamily === "meteora_dlmm");
    expect(meteora?.feeEfficiency).toBeCloseTo(0.00125, 8);
    expect(report.pools.find((pool) => pool.dexFamily === "raydium_clmm")?.feeEfficiency).toBeNull();
  });

  it("explains turnover when no fee tier is published", () => {
    const pools = fixturePools("SPY").map((pool): PoolSnapshot => ({ ...pool, feeTierPct: null }));
    const report = compareOrderflow("SPY", "SPY", pools);
    expect(report.explanation).toContain("collect trading fees");
    expect(report.disclaimer).toBe("Estimates are based on past data");
  });

  it("handles an empty book", () => {
    const report = compareOrderflow("QQQ", "QQQ", []);
    expect(report.winner).toBeNull();
    expect(report.poolCount).toBe(0);
  });
});
