import { describe, expect, it } from "vitest";
import type { Candle } from "../src/types.js";
import { FEE_DISCLAIMER } from "../src/constants.js";
import { optimizeRanges, overlapRatio, rangeBounds } from "../src/engine/optimizer.js";

function candle(iso: string, close: number, volume: number, wick?: { low: number; high: number }): Candle {
  return {
    timestamp: Date.parse(iso) / 1000,
    open: close,
    high: wick?.high ?? close,
    low: wick?.low ?? close,
    close,
    volume,
  };
}

describe("historical fee-data range optimization", () => {
  it("picks Tight when closes sit on parity", () => {
    const candles = Array.from({ length: 8 }, (_, index) =>
      candle(`2026-12-03T${String(15 + index).padStart(2, "0")}:00:00.000Z`, 1, 10),
    );
    const result = optimizeRanges({ candles, spotPrice: 1, now: new Date("2026-12-03T15:00:00.000Z"), dataSource: "fixture" });
    expect(result.anchorMode).toBe("parity");
    expect(result.recommendation?.id).toBe("tight");
    expect(result.recommendation?.timeInRange).toBe(1);
    expect(result.recommendation?.volumeShare).toBe(1);
    expect(result.presets.map((preset) => preset.id)[0]).toBe("tight");
    expect(result.recommendation?.sessionAwareScore).toBeGreaterThan(result.presets[1]?.sessionAwareScore ?? 0);
    expect(result.recommendation?.rationale).toContain("Historical fee-data range optimization");
    expect(result.recommendation?.rationale).toContain("collect trading fees");
    expect(result.recommendation?.rationale).toContain(FEE_DISCLAIMER);
    expect(result.disclaimer).toBe(FEE_DISCLAIMER);
    const shares = result.sessions.reduce((sum, session) => sum + session.volumeShare, 0);
    expect(shares).toBeCloseTo(1, 6);
  });

  it("picks Wide when the live session trades outside the tight band", () => {
    const candles = [
      candle("2026-12-03T15:00:00.000Z", 1, 8),
      candle("2026-12-05T15:00:00.000Z", 0.986, 46),
      candle("2026-12-05T16:00:00.000Z", 1.014, 46),
    ];
    const result = optimizeRanges({
      candles,
      spotPrice: 1,
      now: new Date("2026-12-05T15:00:00.000Z"),
    });
    expect(result.currentSession).toBe("weekend_closed");
    expect(result.anchor).toBe(1);
    expect(result.recommendation?.id).toBe("wide");
    const tight = result.presets.find((preset) => preset.id === "tight");
    const wide = result.presets.find((preset) => preset.id === "wide");
    expect(tight?.sessionVolumeShare).toBe(0);
    expect(wide?.volumeShare).toBe(1);
    expect((wide?.sessionAwareScore ?? 0) > (tight?.sessionAwareScore ?? 0)).toBe(true);
  });

  it("weights a partial wick by the overlap inside the range", () => {
    const bounds = rangeBounds(1, 0.3);
    const ratio = overlapRatio(0.99, 1.01, bounds.lower, bounds.upper);
    expect(ratio).toBeCloseTo(0.15, 2);
    const candles = [candle("2026-12-03T15:00:00.000Z", 1, 10, { low: 0.99, high: 1.01 })];
    const result = optimizeRanges({
      candles,
      now: new Date("2026-12-03T15:00:00.000Z"),
      presets: [{ id: "tight", label: "Tight", widthPct: 0.3 }],
    });
    expect(result.recommendation?.volumeShare).toBeCloseTo(ratio, 6);
    expect(result.recommendation?.timeInRange).toBe(1);
  });

  it("recenters on the live price when it has left the historical cluster", () => {
    const candles = [candle("2026-12-03T15:00:00.000Z", 1, 20), candle("2026-12-03T16:00:00.000Z", 1, 20)];
    const result = optimizeRanges({
      candles,
      spotPrice: 1.015,
      now: new Date("2026-12-03T15:00:00.000Z"),
    });
    expect(result.anchorMode).toBe("spot");
    expect(result.anchor).toBeCloseTo(1.015, 6);
    expect(result.recommendation).toBeTruthy();
    const recommendation = result.recommendation!;
    expect(recommendation.lowerPrice).toBeLessThanOrEqual(1.015);
    expect(recommendation.upperPrice).toBeGreaterThanOrEqual(1.015);
    expect(recommendation.rationale).toContain("live pool price");
  });

  it("returns no recommendation when candles are empty", () => {
    const result = optimizeRanges({ candles: [], now: new Date("2026-12-03T15:00:00.000Z") });
    expect(result.recommendation).toBeNull();
    expect(result.disclaimer).toBe(FEE_DISCLAIMER);
  });
});
