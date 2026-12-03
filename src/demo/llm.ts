import { FEE_DISCLAIMER } from "../constants.js";
import { invokeTool, TOOL_SPECS } from "../mcp/tools.js";
import {
  absorbStep,
  emptyView,
  finish,
  type AgentDeps,
  type AgentStep,
  type AgentView,
  type Emit,
} from "./model.js";

export async function runLlm(
  message: string,
  deps: AgentDeps,
  provider: "openai" | "anthropic",
  emit: Emit = () => undefined,
): Promise<ReturnType<typeof finish>> {
  emit({ type: "status", text: provider === "openai" ? "OpenAI tool-calling" : "Anthropic tool-calling" });
  const steps: AgentStep[] = [];
  const view = emptyView();
  const system = [
    "You are the SoFinance desk assistant for Solana same-stock RWA liquidity.",
    "Use the tools to read CoinGecko or GeckoTerminal data, compare Raydium CLMM, Meteora DLMM, and Orca Whirlpool orderflow, and run historical fee-data range optimization.",
    "When a range is recommended, call prepare_sofinance_handoff so the user gets a non-custodial link. The user signs in their own wallet. Never ask for a private key or a seed phrase.",
    "Explain the session, the leading pool, the recommended width, and the link.",
    `End with this exact sentence: ${FEE_DISCLAIMER}`,
    "Do not promise a result. Say that a position can collect trading fees only while price stays inside the range.",
  ].join(" ");

  const onStep = (step: AgentStep): void => {
    steps.push(step);
    absorbStep(view, step);
    emit({ type: "step", step });
  };

  const answer =
    provider === "openai"
      ? await openaiLoop(message, system, deps, onStep)
      : await anthropicLoop(message, system, deps, onStep);

  if (steps.length === 0) throw new Error("model returned no tool calls");
  await ensureHandoff(deps, steps, view, emit);

  let text = answer;
  if (view.handoff && !text.includes(view.handoff.deepLink)) {
    text = `${text}\n\nReview and sign locally:\n${view.handoff.deepLink}`;
  }
  if (!text.includes(FEE_DISCLAIMER)) text = `${text}\n\n${FEE_DISCLAIMER}`;
  const result = finish(provider, steps, view);
  result.answer = text.trim();
  result.handoffUrl = view.handoff?.deepLink ?? null;
  emit({ type: "done", result });
  return result;
}

async function ensureHandoff(deps: AgentDeps, steps: AgentStep[], view: AgentView, emit: Emit): Promise<void> {
  if (steps.some((step) => step.tool === "prepare_sofinance_handoff" && step.ok)) return;
  const recommendation = view.optimization?.recommendation;
  const pool = view.pool;
  if (!recommendation || !pool || !view.optimization) return;
  const output = await invokeTool(
    "prepare_sofinance_handoff",
    {
      symbol: pool.rootSymbol,
      poolAddress: pool.poolAddress,
      dexId: pool.dexId,
      dexLabel: pool.dexLabel,
      poolName: pool.name,
      lowerPrice: recommendation.lowerPrice,
      upperPrice: recommendation.upperPrice,
      rangeWidthPct: recommendation.widthPct,
      session: view.optimization.currentSession,
      rationale: recommendation.rationale,
    },
    deps,
  );
  const step: AgentStep = {
    tool: "prepare_sofinance_handoff",
    args: { poolAddress: pool.poolAddress, symbol: pool.rootSymbol },
    ok: output.ok,
    summary: output.summary,
    data: output.data,
  };
  steps.push(step);
  absorbStep(view, step);
  emit({ type: "step", step });
}

async function openaiLoop(message: string, system: string, deps: AgentDeps, onStep: (step: AgentStep) => void): Promise<string> {
  const messages: unknown[] = [
    { role: "system", content: system },
    { role: "user", content: message },
  ];
  const tools = TOOL_SPECS.map((spec) => ({
    type: "function",
    function: { name: spec.name, description: spec.description, parameters: spec.parameters },
  }));
  for (let round = 0; round < 6; round += 1) {
    const payload = await postJson("https://api.openai.com/v1/chat/completions", {
      headers: {
        Authorization: `Bearer ${deps.env.OPENAI_API_KEY ?? ""}`,
        "Content-Type": "application/json",
      },
      body: {
        model: deps.env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
        temperature: 0.2,
        messages,
        tools,
      },
    });
    const messageRecord = asRecord(asRecord(first(payload.choices)).message);
    const toolCalls = Array.isArray(messageRecord.tool_calls) ? messageRecord.tool_calls : [];
    if (toolCalls.length === 0) return typeof messageRecord.content === "string" ? messageRecord.content : "";
    messages.push(messageRecord);
    for (const call of toolCalls) {
      const fn = asRecord(asRecord(call).function);
      const name = String(fn.name ?? "");
      const args = parseArgs(fn.arguments);
      const output = await invokeTool(name, args, deps);
      onStep({ tool: name, args, ok: output.ok, summary: output.summary, data: output.data });
      messages.push({ role: "tool", tool_call_id: String(asRecord(call).id ?? name), content: output.text });
    }
  }
  return "Tool round limit reached before a final note.";
}

async function anthropicLoop(
  message: string,
  system: string,
  deps: AgentDeps,
  onStep: (step: AgentStep) => void,
): Promise<string> {
  const messages: unknown[] = [{ role: "user", content: message }];
  const tools = TOOL_SPECS.map((spec) => ({
    name: spec.name,
    description: spec.description,
    input_schema: spec.parameters,
  }));
  for (let round = 0; round < 6; round += 1) {
    const payload = await postJson("https://api.anthropic.com/v1/messages", {
      headers: {
        "x-api-key": deps.env.ANTHROPIC_API_KEY ?? "",
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: {
        model: deps.env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-4-5",
        max_tokens: 1500,
        system,
        tools,
        messages,
      },
    });
    const content = Array.isArray(payload.content) ? payload.content : [];
    const toolUses = content.filter((block) => asRecord(block).type === "tool_use");
    if (toolUses.length === 0) {
      return content
        .filter((block) => asRecord(block).type === "text")
        .map((block) => String(asRecord(block).text ?? ""))
        .join("\n")
        .trim();
    }
    messages.push({ role: "assistant", content });
    const results = [];
    for (const block of toolUses) {
      const record = asRecord(block);
      const name = String(record.name ?? "");
      const args = asRecord(record.input);
      const output = await invokeTool(name, args, deps);
      onStep({ tool: name, args, ok: output.ok, summary: output.summary, data: output.data });
      results.push({ type: "tool_result", tool_use_id: String(record.id ?? name), content: output.text });
    }
    messages.push({ role: "user", content: results });
  }
  return "Tool round limit reached before a final note.";
}

async function postJson(url: string, init: { headers: Record<string, string>; body: unknown }): Promise<Record<string, unknown>> {
  const response = await fetch(url, { method: "POST", headers: init.headers, body: JSON.stringify(init.body) });
  if (!response.ok) throw new Error(`Model HTTP ${response.status}`);
  return asRecord((await response.json()) as unknown);
}

function parseArgs(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value) as unknown);
    } catch {
      return {};
    }
  }
  return asRecord(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : undefined;
}
