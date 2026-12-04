import { USER_AGENT } from "../constants.js";

export const DEFAULT_SOFINANCE_MCP_URL = "https://sofinancelab.xyz/api/mcp";

/** Upstream tools that move or prepare funds. Reads stay available with no token. */
export const TOKEN_TOOLS = new Set([
  "lp_open_quote",
  "lp_open_prepare",
  "lp_open_submit",
  "lp_add_quote",
  "lp_add_prepare",
  "lp_add_submit",
  "lp_withdraw_prepare",
  "lp_withdraw_submit",
]);

export interface SoFinanceConfig {
  url: string;
  token?: string;
}

export interface SoFinanceTransportRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

export interface SoFinanceTransportResponse {
  status: number;
  contentType: string;
  body: string;
  headers: Record<string, string>;
}

export interface SoFinanceTransport {
  post(request: SoFinanceTransportRequest): Promise<SoFinanceTransportResponse>;
}

export interface SoFinanceRpc {
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface SoFinanceToolInfo {
  name: string;
  description?: string;
}

interface JsonRpcError {
  code?: number;
  message?: string;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: JsonRpcError;
}

export class SoFinanceRpcError extends Error {
  readonly status: number | null;
  readonly code: number | null;

  constructor(message: string, status: number | null = null, code: number | null = null) {
    super(message);
    this.name = "SoFinanceRpcError";
    this.status = status;
    this.code = code;
  }
}

export function loadSoFinanceConfig(env: NodeJS.ProcessEnv = process.env): SoFinanceConfig {
  const raw = env.SOFINANCE_MCP_URL?.trim();
  const url = (raw && raw.length > 0 ? raw : DEFAULT_SOFINANCE_MCP_URL).replace(/\/+$/, "");
  const token = env.SOFINANCE_MCP_TOKEN?.trim();
  return token ? { url, token } : { url };
}

export function tokenRequiredMessage(tool: string): string {
  return `${tool} needs SOFINANCE_MCP_TOKEN. Position reads and tx_status work without it. Create a 24-hour token at https://sofinancelab.xyz/app/ai by connecting your wallet and signing there, then set SOFINANCE_MCP_TOKEN. This server never accepts a private key.`;
}

export function createFetchTransport(fetchImpl: typeof fetch = globalThis.fetch): SoFinanceTransport {
  return {
    async post(request) {
      const response = await fetchImpl(request.url, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        ...(request.signal ? { signal: request.signal } : {}),
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      return {
        status: response.status,
        contentType: response.headers.get("content-type") ?? "",
        body: await response.text(),
        headers,
      };
    },
  };
}

export function parseRpcMessages(contentType: string, body: string): JsonRpcMessage[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  const sse = contentType.includes("text/event-stream") || trimmed.startsWith("data:") || trimmed.startsWith("event:");
  if (!sse) {
    const parsed = JSON.parse(trimmed) as unknown;
    return Array.isArray(parsed) ? (parsed as JsonRpcMessage[]) : [parsed as JsonRpcMessage];
  }
  const messages: JsonRpcMessage[] = [];
  for (const block of trimmed.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (!data || data === "[DONE]") continue;
    messages.push(JSON.parse(data) as JsonRpcMessage);
  }
  return messages;
}

export function unwrapToolResult(result: unknown): unknown {
  if (typeof result !== "object" || result === null) return result;
  const record = result as Record<string, unknown>;
  if (typeof record.structuredContent === "object" && record.structuredContent !== null) return record.structuredContent;
  if (!Array.isArray(record.content)) return result;
  const text = record.content
    .map((block) => {
      if (typeof block !== "object" || block === null) return "";
      const entry = block as { type?: string; text?: string };
      return entry.type === "text" && typeof entry.text === "string" ? entry.text : "";
    })
    .filter((part) => part.length > 0)
    .join("\n");
  if (!text) return result;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { text };
  }
}

export class SoFinanceClient implements SoFinanceRpc {
  private nextId = 1;
  private sessionId: string | null = null;
  private readonly url: string;
  private readonly token: string | undefined;
  private readonly transport: SoFinanceTransport;

  constructor(options: { url?: string; token?: string; transport?: SoFinanceTransport } = {}) {
    this.url = (options.url ?? DEFAULT_SOFINANCE_MCP_URL).replace(/\/+$/, "");
    this.token = options.token?.trim() || undefined;
    this.transport = options.transport ?? createFetchTransport();
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env, transport?: SoFinanceTransport): SoFinanceClient {
    const config = loadSoFinanceConfig(env);
    return new SoFinanceClient({ url: config.url, ...(config.token ? { token: config.token } : {}), ...(transport ? { transport } : {}) });
  }

  async listTools(): Promise<SoFinanceToolInfo[]> {
    const result = await this.rpc("tools/list", {});
    const record = typeof result === "object" && result !== null ? (result as { tools?: SoFinanceToolInfo[] }) : {};
    return Array.isArray(record.tools) ? record.tools : [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (TOKEN_TOOLS.has(name) && !this.token) {
      throw new SoFinanceRpcError(tokenRequiredMessage(name), 401, null);
    }
    const result = await this.rpc("tools/call", { name, arguments: args });
    if (typeof result === "object" && result !== null && (result as { isError?: boolean }).isError === true) {
      const unwrapped = unwrapToolResult(result);
      const message = readErrorText(unwrapped) ?? readErrorText(result) ?? `${name} failed`;
      throw new SoFinanceRpcError(withTokenHint(name, message, 401), null, null);
    }
    return unwrapToolResult(result);
  }

  private async rpc(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId;
    this.nextId += 1;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    let response = await this.post(payload);
    if (response.status === 429) {
      const retryAfter = Number(response.headers["retry-after"] ?? "");
      if (Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 8) {
        await delay(retryAfter * 1000);
        response = await this.post(payload);
      }
    }
    const session = response.headers["mcp-session-id"];
    if (session) this.sessionId = session;
    if (response.status === 401 || response.status === 403) {
      throw new SoFinanceRpcError(tokenRequiredMessage(method), response.status, null);
    }
    if (response.status >= 400) {
      throw new SoFinanceRpcError(httpError(response), response.status, null);
    }
    let messages: JsonRpcMessage[];
    try {
      messages = parseRpcMessages(response.contentType, response.body);
    } catch {
      throw new SoFinanceRpcError("SoFinance MCP response was not JSON", response.status, null);
    }
    const message = messages.find((item) => item.id === id) ?? messages.find((item) => item.result !== undefined || item.error);
    if (!message) throw new SoFinanceRpcError("SoFinance MCP response had no result", response.status, null);
    if (message.error) {
      const text = message.error.message?.trim() || "SoFinance MCP request failed";
      throw new SoFinanceRpcError(withTokenHint(method, text, response.status), response.status, message.error.code ?? null);
    }
    return message.result;
  }

  private post(body: string): Promise<SoFinanceTransportResponse> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": USER_AGENT,
      "MCP-Protocol-Version": "2025-03-26",
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    return this.transport.post({
      url: this.url,
      headers,
      body,
      signal: AbortSignal.timeout(20_000),
    });
  }
}

function httpError(response: SoFinanceTransportResponse): string {
  try {
    const parsed = JSON.parse(response.body) as JsonRpcMessage;
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // Fall through to the status line.
  }
  const snippet = response.body.trim().slice(0, 180);
  return snippet ? `SoFinance MCP HTTP ${response.status}: ${snippet}` : `SoFinance MCP HTTP ${response.status}`;
}

function withTokenHint(method: string, message: string, status: number | null): string {
  if (status !== 401 && status !== 403 && !/token|unauthorized|forbidden/i.test(message)) return message;
  if (message.includes("SOFINANCE_MCP_TOKEN")) return message;
  return `${message} Set SOFINANCE_MCP_TOKEN for prepare and submit tools. This server never accepts a private key.`;
}

function readErrorText(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.error === "string" && record.error.trim()) return record.error.trim();
  if (typeof record.message === "string" && record.message.trim()) return record.message.trim();
  if (typeof record.text === "string" && record.text.trim()) return record.text.trim();
  return null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
