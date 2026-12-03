import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { FixtureMarketData } from "../src/data/fixtures.js";
import { createMcpServer } from "../src/mcp/server.js";

describe("MCP stdio server", () => {
  it("lists tools and answers a session call over the in-memory transport", async () => {
    const server = createMcpServer({
      client: new FixtureMarketData(),
      now: () => new Date("2026-12-03T15:00:00.000Z"),
    });
    const client = new Client({ name: "sofinance-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        "compare_dex_orderflow",
        "get_us_market_session",
        "list_rwa_stock_pools",
        "optimize_lp_range",
        "prepare_sofinance_handoff",
      ]);
      const result = await client.callTool({
        name: "get_us_market_session",
        arguments: { at: "2026-12-03T15:00:00.000Z" },
      });
      const content = "content" in result && Array.isArray(result.content) ? result.content : [];
      const text = content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
      expect(text).toContain("regular");
      expect(text).toContain("Fees not guaranteed");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
