import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FEE_DISCLAIMER } from "../constants.js";
import { loadConfig, sourceLabel } from "../config.js";
import { sessionSnapshot } from "../engine/session.js";
import { createRuntime } from "../runtime.js";
import { runAgent } from "./agent.js";
import { PRESETS } from "./prompts.js";

const runtime = createRuntime();
const port = Number(process.env.PORT ?? 47821);
const host = process.env.HOST ?? "0.0.0.0";
const html = readFileSync(fileURLToPath(new URL("./public/index.html", import.meta.url)), "utf8").replace(
  "/*__PRESETS__*/",
  JSON.stringify(PRESETS),
);

const server = createServer((req, res) => {
  void handle(req, res);
});

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      send(res, 200, "text/html; charset=utf-8", html);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/session") {
      const config = loadConfig();
      send(
        res,
        200,
        "application/json; charset=utf-8",
        JSON.stringify({
          session: sessionSnapshot(new Date()),
          source: sourceLabel(config),
          disclaimer: FEE_DISCLAIMER,
        }),
      );
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const raw = await readBody(req, 32_000);
      let message = "";
      try {
        const parsed = JSON.parse(raw) as { message?: unknown };
        message = typeof parsed.message === "string" ? parsed.message.trim() : "";
      } catch {
        send(res, 400, "application/json; charset=utf-8", JSON.stringify({ error: "Message was not JSON" }));
        return;
      }
      if (!message) {
        send(res, 400, "application/json; charset=utf-8", JSON.stringify({ error: "Message is empty" }));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
      });
      await runAgent(message, runtime, (event) => {
        res.write(`${JSON.stringify(event)}\n`);
      });
      res.end();
      return;
    }
    send(res, 404, "text/plain; charset=utf-8", "Not found");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed";
    if (!res.headersSent) {
      send(res, 500, "application/json; charset=utf-8", JSON.stringify({ error: message }));
      return;
    }
    res.write(`${JSON.stringify({ type: "error", message })}\n`);
    res.end();
  }
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

function readBody(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        reject(new Error("Message is too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

server.listen(port, host, () => {
  console.log(`SoFinance RWA desk  http://127.0.0.1:${port}`);
  console.log(`Data source: ${runtime.source}`);
  console.log(FEE_DISCLAIMER);
});
