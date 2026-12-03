import { describe, expect, it } from "vitest";
import { isSameStockPair, pairRoot, symbolFamily } from "../src/data/symbols.js";

describe("same-stock symbols", () => {
  it("keeps SPCX as a root and still pairs it with SPCXx", () => {
    expect(symbolFamily("SPCX")).toMatchObject({ root: "SPCX", xStock: "SPCXx" });
    expect(symbolFamily("SPCXx").root).toBe("SPCX");
    expect(symbolFamily("SPCXX").root).toBe("SPCX");
    expect(pairRoot("SPCX", "SPCXx")).toBe("SPCX");
    expect(isSameStockPair("SPCXx", "SPCX")).toBe(true);
  });

  it("strips the xStock suffix on NVDA, TSLA, SPY, and ANT", () => {
    expect(symbolFamily("NVDAx").root).toBe("NVDA");
    expect(symbolFamily("NVDAX").root).toBe("NVDA");
    expect(symbolFamily("NVDA").root).toBe("NVDA");
    expect(symbolFamily("TSLAx").root).toBe("TSLA");
    expect(symbolFamily("SPYx").root).toBe("SPY");
    expect(symbolFamily("ANTx").root).toBe("ANT");
    expect(pairRoot("NVDA", "NVDAx")).toBe("NVDA");
    expect(pairRoot("ANTx", "ANT")).toBe("ANT");
  });

  it("rejects stables, SOL, and mixed tickers", () => {
    expect(isSameStockPair("NVDAx", "USDC")).toBe(false);
    expect(isSameStockPair("SOL", "USDC")).toBe(false);
    expect(isSameStockPair("SPCX", "ANT")).toBe(false);
    expect(isSameStockPair("NVDA", "NVDA")).toBe(false);
    expect(pairRoot("SOL", "SOLx")).toBeNull();
  });
});
