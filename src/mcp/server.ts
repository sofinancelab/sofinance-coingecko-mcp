import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { pathToFileURL } from "node:url";
import { FEE_DISCLAIMER } from "../constants.js";
import { createRuntime } from "../runtime.js";
import { invokeTool, TOOL_SPECS, type ToolDeps } from "./tools.js";

export function createMcpServer(deps: ToolDeps): McpServer {
  const server = new McpServer({
    name: "sofinance-coingecko-rwa",
    title: "SoFinance RWA desk",
    version: "1.0.0",
    description: `Solana same-stock RWA pool snapshots, cross-DEX orderflow, historical fee-data range optimization, and a non-custodial SoFinance open, add, reduce, and close flow. ${FEE_DISCLAIMER}`,
    websiteUrl: "https://sofinancelab.xyz",
  });

  for (const spec of TOOL_SPECS) {
    server.registerTool(
      spec.name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.shape,
        annotations: spec.annotations ?? {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: true,
        },
      },
      async (args) => {
        const output = await invokeTool(spec.name, args, deps);
        return {
          content: [{ type: "text", text: output.text }],
          ...(output.ok ? {} : { isError: true as const }),
        };
      },
    );
  }

  return server;
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const href = pathToFileURL(entry).href;
  return import.meta.url === href || import.meta.url.endsWith(entry);
}

async function main(): Promise<void> {
  const runtime = createRuntime();
  const server = createMcpServer({ client: runtime.client, now: runtime.now, sofinance: runtime.sofinance });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[sofinance-rwa] stdio ready (${runtime.source})`);
}

if (invokedDirectly()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "MCP server failed";
    console.error(`[sofinance-rwa] ${message}`);
    process.exitCode = 1;
  });
}
