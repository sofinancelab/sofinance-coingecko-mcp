import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { present } from "../src/mcp/present.js";
import {
  CLMM,
  DEMO_POOL,
  HARD_MAX_TX,
  HARD_MAX_USD,
  SPCX_MINT,
  USDC_MINT,
  capsFromEnv,
  commitLedger,
  decideSend,
  emptyLedger,
  evaluateGuard,
  inspectScope,
  loadLedgerText,
  resolvePoolAllowlist,
} from "../examples/wallet-bridge/guards.mjs";

const wallet = "Wallet1111111111111111111111111111111111111";

function usdc(amount: string, decimals = 6, sign: "MINUS" | "PLUS" = "MINUS") {
  return {
    sim: {
      expectedChanges: [{
        type: "AssetChange",
        changeSign: sign,
        asset: { type: "fungible", symbol: "USDC", mint: USDC_MINT, decimals, amount },
      }],
    },
    parked: { action: "open" },
    ledger: emptyLedger(),
    maxUsd: HARD_MAX_USD,
    maxTx: HARD_MAX_TX,
  };
}

describe("wallet bridge caps", () => {
  it("defaults to $13 and 8 transactions", () => {
    expect(capsFromEnv({})).toEqual({ maxUsd: 13, maxTx: 8 });
    const atCap = evaluateGuard(usdc("13000000"));
    expect(atCap.problems).toEqual([]);
    const over = evaluateGuard(usdc("13010000"));
    expect(over.problems.some((p) => p.includes("$13"))).toBe(true);
  });

  it("rejects a non-finite cap and will not raise the ceiling", () => {
    expect(() => capsFromEnv({ BRIDGE_MAX_USD: "NaN" })).toThrow(/finite/);
    expect(() => capsFromEnv({ BRIDGE_MAX_TX: "NaN" })).toThrow(/finite/);
    expect(capsFromEnv({ BRIDGE_MAX_USD: "100", BRIDGE_MAX_TX: "20" })).toEqual({ maxUsd: 13, maxTx: 8 });
    const capped = evaluateGuard({ ...usdc("14000000"), maxUsd: capsFromEnv({ BRIDGE_MAX_USD: "100" }).maxUsd });
    expect(capped.problems.some((p) => p.includes("$13"))).toBe(true);
  });
});

describe("wallet bridge ledger", () => {
  it("refuses a send when there is no readable ledger", () => {
    expect(loadLedgerText(null).ok).toBe(false);
    expect(loadLedgerText("").ok).toBe(false);
    expect(loadLedgerText("{").ok).toBe(false);
    const guarded = evaluateGuard({ ...usdc("1000000"), ledger: null });
    expect(guarded.problems).toContain("ledger cannot be read");
    expect(decideSend({ ledger: null, depositUsd: 1, maxUsd: 13, maxTx: 8 }).ok).toBe(false);
  });

  it("refuses a send when the ledger cannot be written", () => {
    const book = emptyLedger();
    const saved = commitLedger(book, { outUsd: 1, action: "open" }, () => {
      throw new Error("disk full");
    });
    expect(saved.ok).toBe(false);
    expect(book).toEqual({ count: 0, outUsd: 0, sends: [] });
  });
});

describe("wallet bridge amounts and mints", () => {
  it("rejects a negative amount and an overflowing amount", () => {
    expect(evaluateGuard(usdc("-1")).problems).toContain("negative amount");
    expect(evaluateGuard(usdc("99999999999999999999")).problems).toContain("overflow amount");
  });

  it("rejects wrong decimals instead of trusting them", () => {
    const problems = evaluateGuard(usdc("13", 0)).problems;
    expect(problems).toContain("wrong decimals");
    expect(problems.some((p) => p.includes("per-step cap"))).toBe(false);
  });

  it("rejects a fake token that copies the SPCX symbol", () => {
    const problems = evaluateGuard({
      sim: {
        expectedChanges: [{
          type: "AssetChange",
          changeSign: "MINUS",
          asset: {
            type: "fungible",
            symbol: "SPCX",
            mint: "FakeSpcxMint111111111111111111111111111",
            decimals: 6,
            amount: "1000000",
          },
        }],
      },
      parked: { action: "open" },
      ledger: emptyLedger(),
      prices: { SPCX: 1 },
      maxUsd: HARD_MAX_USD,
      maxTx: HARD_MAX_TX,
    }).problems;
    expect(problems).toContain("unexpected mint for SPCX");
    expect(problems.some((p) => p.includes(SPCX_MINT))).toBe(false);
  });
});

describe("wallet bridge pool allowlist", () => {
  const base = {
    wallet,
    signers: [wallet],
    accounts: [wallet, DEMO_POOL, CLMM],
    programIds: [CLMM],
    ledger: emptyLedger(),
  };

  it("keeps an empty allowlist on the demo SPCX pool", () => {
    expect([...resolvePoolAllowlist(undefined)]).toEqual([DEMO_POOL]);
    expect([...resolvePoolAllowlist("")]).toEqual([DEMO_POOL]);
    expect([...resolvePoolAllowlist("  ,  ")]).toEqual([DEMO_POOL]);
  });

  it("refuses a missing pool id", () => {
    const { problems } = inspectScope({
      ...base,
      parked: { action: "add", poolId: null },
      allowedPools: resolvePoolAllowlist(undefined),
    });
    expect(problems).toContain("missing poolId");
  });

  it("refuses a pool that is not on the allowlist", () => {
    const other = "OtherPool111111111111111111111111111111111";
    const { problems } = inspectScope({
      ...base,
      accounts: [wallet, other, CLMM],
      parked: { action: "add", poolId: other },
      allowedPools: resolvePoolAllowlist(undefined),
    });
    expect(problems).toContain("pool is not on the allow list");
  });
});

describe("prepare_add_liquidity parking", () => {
  it("does not leave a pending add without a pool id", () => {
    const dir = mkdtempSync(join(tmpdir(), "park-"));
    try {
      const text = present("prepare_add_liquidity", { amount: "1", wallet }, {
        unsignedTransaction: "dGVzdA==",
        result: { summary: { quote: { inputMint: USDC_MINT, inputDecimals: 6 } } },
      }, dir);
      expect(text).toContain("pool id is missing");
      expect(text).not.toContain("preparedRef");
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parks an add when the pool id is present", () => {
    const dir = mkdtempSync(join(tmpdir(), "park-"));
    try {
      const text = present("prepare_add_liquidity", { amount: "1", wallet, poolId: DEMO_POOL }, {
        unsignedTransaction: "dGVzdA==",
        result: { summary: { quote: { inputMint: USDC_MINT, inputDecimals: 6, poolId: DEMO_POOL } } },
      }, dir);
      expect(text).toContain("preparedRef");
      const [file] = readdirSync(dir);
      expect(file).toBeTruthy();
      const parked = JSON.parse(readFileSync(join(dir, file as string), "utf8")) as { poolId: string };
      expect(parked.poolId).toBe(DEMO_POOL);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
