import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { FixtureMarketData } from "../src/data/fixtures.js";
import { createMcpServer } from "../src/mcp/server.js";
import { toolNames } from "../src/mcp/tools.js";

describe("MCP stdio server", () => {
  it("lists tools and answers a session call over the in-memory transport", async () => {
    const server = createMcpServer({
      client: new FixtureMarketData(),
      now: () => new Date("2026-12-03T15:00:00.000Z"),
      sofinance: {
        async callTool() {
          throw new Error("SoFinance bridge was not part of this call");
        },
      },
    });
    const client = new Client({ name: "sofinance-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([...toolNames()].sort());
      const result = await client.callTool({
        name: "get_us_market_session",
        arguments: { at: "2026-12-03T15:00:00.000Z" },
      });
      const content = "content" in result && Array.isArray(result.content) ? result.content : [];
      const text = content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
      expect(text).toContain("regular");
      expect(text).toContain("Estimates are based on past data");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
