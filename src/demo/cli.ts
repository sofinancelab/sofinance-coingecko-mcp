import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { FEE_DISCLAIMER } from "../constants.js";
import { createRuntime } from "../runtime.js";
import { runAgent } from "./agent.js";
import { resolveProvider } from "./model.js";
import { PRESETS } from "./prompts.js";

async function runOnce(message: string): Promise<void> {
  const runtime = createRuntime();
  const provider = resolveProvider(runtime.env);
  console.log(provider ? `Planner: ${provider}` : "Planner: built-in (no model key)");
  await runAgent(message, runtime, (event) => {
    if (event.type === "status") console.log(event.text);
    if (event.type === "step") {
      const mark = event.step.ok ? "ok" : "error";
      console.log(`\n[${mark}] ${event.step.tool}`);
      console.log(`  ${event.step.summary}`);
    }
    if (event.type === "done") console.log(`\n${event.result.answer}\n`);
    if (event.type === "error") {
      console.error(event.message);
      process.exitCode = 1;
    }
  });
}

async function main(): Promise<void> {
  const initial = process.argv
    .slice(2)
    .filter((arg) => arg !== "--once")
    .join(" ")
    .trim();
  if (initial) {
    await runOnce(initial);
    return;
  }
  if (!stdin.isTTY) {
    const text = (await readStdin()).trim();
    if (!text) throw new Error("Pass a prompt, for example: npm run demo -- Optimize SPCX same-stock LP range right now");
    await runOnce(text);
    return;
  }

  console.log("SoFinance RWA desk");
  console.log("Same-stock Solana pools, 24/7 session ranges, non-custodial handoff.");
  console.log(FEE_DISCLAIMER);
  console.log("Presets:");
  for (const preset of PRESETS) console.log(`  - ${preset}`);
  console.log("Type exit to leave.\n");

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    while (true) {
      const message = (await rl.question("desk> ")).trim();
      if (!message) continue;
      if (message === "exit" || message === "quit") break;
      await runOnce(message);
    }
  } finally {
    rl.close();
  }
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stdin.on("error", reject);
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Demo failed";
  console.error(message);
  process.exitCode = 1;
});
