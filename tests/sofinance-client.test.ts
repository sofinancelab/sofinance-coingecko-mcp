import { describe, expect, it } from "vitest";
import {
  SoFinanceClient,
  SoFinanceRpcError,
  loadSoFinanceConfig,
  parseRpcMessages,
  tokenRequiredMessage,
  unwrapToolResult,
  type SoFinanceTransport,
} from "../src/sofinance/client.js";

function jsonTransport(body: unknown, status = 200, contentType = "application/json"): SoFinanceTransport {
  return {
    async post() {
      return { status, contentType, body: JSON.stringify(body), headers: {} };
    },
  };
}

describe("SoFinance JSON-RPC client", () => {
  it("defaults the public endpoint and keeps an empty token unset", () => {
    expect(loadSoFinanceConfig({}).url).toBe("https://sofinancelab.xyz/api/mcp");
    expect(loadSoFinanceConfig({}).token).toBeUndefined();
    expect(loadSoFinanceConfig({ SOFINANCE_MCP_URL: "https://example.test/mcp/", SOFINANCE_MCP_TOKEN: " abc " })).toEqual({
      url: "https://example.test/mcp",
      token: "abc",
    });
  });

  it("calls a read tool without an Authorization header", async () => {
    let headers: Record<string, string> = {};
    const transport: SoFinanceTransport = {
      async post(request) {
        headers = request.headers;
        expect(request.body).toContain('"method":"tools/call"');
        expect(request.headers.Accept).toContain("text/event-stream");
        return {
          status: 200,
          contentType: "application/json",
          headers: {},
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { content: [{ type: "text", text: JSON.stringify({ positions: [] }) }] },
          }),
        };
      },
    };
    const client = new SoFinanceClient({ url: "https://example.test/mcp", transport });
    const data = await client.callTool("positions_list", { wallet: "Wallet1111111111111111111111111111111111" });
    expect(data).toEqual({ positions: [] });
    expect(headers.Authorization).toBeUndefined();
  });

  it("sends the bearer token and reads an SSE result", async () => {
    const transport: SoFinanceTransport = {
      async post(request) {
        expect(request.headers.Authorization).toBe("Bearer secret-token");
        const body = [
          "event: message",
          'data: {"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"signUrl":"https://sofinancelab.xyz/sign"}}}',
          "",
        ].join("\n");
        return { status: 200, contentType: "text/event-stream; charset=utf-8", headers: {}, body };
      },
    };
    const client = new SoFinanceClient({ url: "https://example.test/mcp", token: "secret-token", transport });
    await expect(client.callTool("lp_open_prepare", { wallet: "w" })).resolves.toEqual({
      signUrl: "https://sofinancelab.xyz/sign",
    });
  });

  it("refuses a prepare tool before any request when the token is missing", async () => {
    const transport: SoFinanceTransport = {
      async post() {
        throw new Error("network should stay idle");
      },
    };
    const client = new SoFinanceClient({ transport });
    await expect(client.callTool("lp_open_prepare", {})).rejects.toThrow(tokenRequiredMessage("lp_open_prepare"));
  });

  it("surfaces a JSON-RPC error and an HTTP 401 hint", async () => {
    const rpc = new SoFinanceClient({
      token: "secret-token",
      transport: jsonTransport({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "permit mismatch" } }),
    });
    await expect(rpc.callTool("tx_status", { signature: "sig" })).rejects.toMatchObject({ code: -32000, message: "permit mismatch" });

    const denied = new SoFinanceClient({
      transport: jsonTransport({ jsonrpc: "2.0", id: 1, error: { message: "unauthorized" } }, 401),
    });
    await expect(denied.listTools()).rejects.toBeInstanceOf(SoFinanceRpcError);
    await expect(denied.listTools()).rejects.toThrow(/SOFINANCE_MCP_TOKEN/);
  });

  it("parses SSE blocks and unwraps text content", () => {
    const messages = parseRpcMessages("text/event-stream", 'data: {"jsonrpc":"2.0","id":7,"result":{"ok":1}}\n\n');
    expect(messages[0]?.id).toBe(7);
    expect(unwrapToolResult({ content: [{ type: "text", text: "{\"n\":1}" }] })).toEqual({ n: 1 });
    expect(unwrapToolResult({ structuredContent: { n: 2 }, content: [{ type: "text", text: "{\"n\":1}" }] })).toEqual({ n: 2 });
  });
});
