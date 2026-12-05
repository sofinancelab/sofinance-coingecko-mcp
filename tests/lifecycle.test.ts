import { describe, expect, it } from "vitest";
import { FixtureMarketData } from "../src/data/fixtures.js";
import { invokeTool, toolNames } from "../src/mcp/tools.js";
import type { ToolDeps } from "../src/mcp/tools.js";
import { SoFinanceClient, type SoFinanceRpc, type SoFinanceTransport } from "../src/sofinance/client.js";
import { assessPositionHealth } from "../src/sofinance/health.js";

const wallet = "Wallet1111111111111111111111111111111111";
const mint = "Mint11111111111111111111111111111111111111";
const pool = "Pool11111111111111111111111111111111111111";

function recording(responses: Record<string, unknown> = {}): { rpc: SoFinanceRpc; calls: { name: string; args: Record<string, unknown> }[] } {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    rpc: {
      async callTool(name, args) {
        calls.push({ name, args });
        return responses[name] ?? { ok: true, name };
      },
    },
  };
}

function deps(sofinance: SoFinanceRpc, now = () => new Date("2026-12-04T01:25:00.000Z")): ToolDeps {
  return { client: new FixtureMarketData("NVDA"), now, sofinance };
}

describe("position health", () => {
  it("flags a weekday overnight close separately from the weekend", () => {
    const overnight = assessPositionHealth(
      { inRange: true, price: 1.0001, lowerPrice: 1, upperPrice: 1.002 },
      "overnight_closed",
    );
    expect(overnight.offSession).toBe(true);
    expect(overnight.outsideRegularSession).toBe(true);
    expect(overnight.inRange).toBe(true);
    expect(overnight.nearRangeEdge).toBe(true);
    expect(overnight.notes.join(" ")).toContain("weekday overnight");

    const weekend = assessPositionHealth({ status: "out_of_range" }, "weekend_closed");
    expect(weekend.offSession).toBe(true);
    expect(weekend.inRange).toBe(false);
    expect(weekend.notes.join(" ")).toContain("weekend");

    const regular = assessPositionHealth({ inRange: true, nearEdge: false }, "regular");
    expect(regular.offSession).toBe(false);
    expect(regular.outsideRegularSession).toBe(false);
    expect(regular.nearRangeEdge).toBe(false);
  });
});

describe("lifecycle tools", () => {
  it("keeps the original five tools and adds the wallet flow", () => {
    expect(toolNames().slice(0, 5)).toEqual([
      "list_rwa_stock_pools",
      "compare_dex_orderflow",
      "optimize_lp_range",
      "prepare_sofinance_handoff",
      "get_us_market_session",
    ]);
    expect(toolNames()).toEqual(
      expect.arrayContaining([
        "list_wallet_positions",
        "inspect_position_health",
        "quote_open_position",
        "prepare_open_position",
        "submit_open_position",
        "quote_add_liquidity",
        "prepare_add_liquidity",
        "submit_add_liquidity",
        "prepare_withdraw_or_close",
        "submit_withdraw_or_close",
        "check_tx_status",
      ]),
    );
  });

  it("lists positions and inspects health against the overnight session", async () => {
    const bridge = recording({
      position_get_range_status: { inRange: true, nearEdge: false, price: 1, lowerPrice: 0.99, upperPrice: 1.01 },
      position_get_performance: { holdingDays: 2 },
    });
    const listed = await invokeTool("list_wallet_positions", { wallet }, deps(bridge.rpc));
    expect(listed.ok).toBe(true);
    expect(bridge.calls[0]).toEqual({ name: "positions_list", args: { wallet } });

    const health = await invokeTool("inspect_position_health", { positionMint: mint, wallet }, deps(bridge.rpc));
    expect(health.ok).toBe(true);
    const data = health.data as { health: { offSession: boolean }; session: { session: string }; disclaimer: string };
    expect(data.session.session).toBe("overnight_closed");
    expect(data.health.offSession).toBe(true);
    expect(data.disclaimer).toBe("Estimates are based on past data");
    expect(bridge.calls.map((call) => call.name)).toEqual([
      "positions_list",
      "position_get_range_status",
      "position_get_performance",
    ]);
  });

  it("forwards open, add, reduce, and close without taking a private key", async () => {
    const bridge = recording({
      lp_open_prepare: { signUrl: "https://sofinancelab.xyz/sign/open", unsignedTransaction: "dHh4", permit: "permit-open" },
      lp_withdraw_prepare: { signUrl: "https://sofinancelab.xyz/sign/close", permit: "permit-close" },
    });
    const prepared = await invokeTool(
      "prepare_open_position",
      { wallet, poolId: pool, inputMint: "USDC", inputKind: "token", amount: "10" },
      deps(bridge.rpc),
    );
    expect(prepared.ok).toBe(true);
    expect(prepared.summary).toContain("https://sofinancelab.xyz/sign/open");
    const open = prepared.data as { permit: string; unsignedTransaction: string };
    expect(open.permit).toBe("permit-open");
    expect(open.unsignedTransaction).toBe("dHh4");

    const reduce = await invokeTool("prepare_withdraw_or_close", { wallet, positionMint: mint, percent: 25 }, deps(bridge.rpc));
    expect(reduce.ok).toBe(true);
    const close = await invokeTool(
      "prepare_withdraw_or_close",
      { wallet, positionMint: mint, percent: 100, receive: "usdc" },
      deps(bridge.rpc),
    );
    expect(close.ok).toBe(true);
    expect(bridge.calls.filter((call) => call.name === "lp_withdraw_prepare").map((call) => call.args.percent)).toEqual([25, 100]);

    const rejected = await invokeTool(
      "submit_open_position",
      { wallet, signedTransaction: "signed", permit: "permit-open", summary: { privateKey: "nope" } },
      deps(bridge.rpc),
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.summary).toContain("never accepts a private key");
    expect(bridge.calls.some((call) => call.name === "lp_open_submit")).toBe(false);
  });

  it("asks for a token before a write and still allows a status read", async () => {
    const transport: SoFinanceTransport = {
      async post(request) {
        const body = JSON.parse(request.body) as { method: string };
        expect(body.method).toBe("tools/call");
        return {
          status: 200,
          contentType: "application/json",
          headers: {},
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { status: "confirmed" } }),
        };
      },
    };
    const sofinance = new SoFinanceClient({ url: "https://example.test/mcp", transport });
    const blocked = await invokeTool(
      "quote_add_liquidity",
      { wallet, positionMint: mint, inputMint: "USDC", inputKind: "token", amount: "5" },
      deps(sofinance),
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.summary).toContain("SOFINANCE_MCP_TOKEN");

    const status = await invokeTool("check_tx_status", { signature: "5".repeat(64) }, deps(sofinance));
    expect(status.ok).toBe(true);
    expect(status.summary).toContain("confirmed");
  });
});
