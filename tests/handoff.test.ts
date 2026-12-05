import { describe, expect, it } from "vitest";
import { fixturePools } from "../src/data/fixtures.js";
import { buildHandoff, isPoolAddress } from "../src/engine/handoff.js";

describe("SoFinance handoff", () => {
  it("builds an unsigned deep link and keeps keys out of the payload", () => {
    const pool = fixturePools("SPCX")[0];
    expect(pool).toBeTruthy();
    expect(isPoolAddress(pool!.poolAddress)).toBe(true);
    for (const item of fixturePools("ANT")) expect(isPoolAddress(item.poolAddress)).toBe(true);

    const result = buildHandoff({
      poolAddress: pool!.poolAddress,
      dexId: pool!.dexId,
      dexLabel: pool!.dexLabel,
      symbol: "SPCX",
      poolName: pool!.name,
      lowerPrice: 0.9985,
      upperPrice: 1.0015,
      rangeWidthPct: 0.3,
      session: "regular",
      rationale: "Desk range. Estimates are based on past data",
    });

    const url = new URL(result.deepLink);
    expect(url.origin + url.pathname).toBe("https://sofinancelab.xyz/app");
    expect(url.searchParams.get("network")).toBe("solana");
    expect(url.searchParams.get("pool")).toBe(pool!.poolAddress);
    expect(url.searchParams.get("dex")).toBe("raydium-clmm");
    expect(url.searchParams.get("symbol")).toBe("SPCX");
    expect(url.searchParams.get("lower")).toBe("0.99850000");
    expect(url.searchParams.get("upper")).toBe("1.00150000");
    expect(url.searchParams.get("width_pct")).toBe("0.3000");
    expect(url.searchParams.get("session")).toBe("regular");
    expect(result.unsignedPosition.signing).toBe("unsigned");
    expect(result.unsignedPosition.custody).toBe("non-custodial");
    expect(result.disclaimer).toBe("Estimates are based on past data");
    expect(JSON.stringify(result)).not.toContain("privateKey");
    expect(result.deepLink).not.toContain("secret");
  });

  it("rejects a bad address and inverted bounds", () => {
    expect(() =>
      buildHandoff({
        poolAddress: "not-an-address",
        dexId: "orca",
        dexLabel: "Orca Whirlpool",
        symbol: "NVDA",
        lowerPrice: 1,
        upperPrice: 1.1,
        rangeWidthPct: 1,
        session: "regular",
        rationale: "nope",
      }),
    ).toThrow(/Solana address/);

    const pool = fixturePools("NVDA")[1]!;
    expect(() =>
      buildHandoff({
        poolAddress: pool.poolAddress,
        dexId: pool.dexId,
        dexLabel: pool.dexLabel,
        symbol: "NVDA",
        lowerPrice: 1.2,
        upperPrice: 1.1,
        rangeWidthPct: 1,
        session: "extended",
        rationale: "inverted",
      }),
    ).toThrow(/lower/);
  });
});
