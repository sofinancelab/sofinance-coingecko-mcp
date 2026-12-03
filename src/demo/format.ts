import { FEE_DISCLAIMER } from "../constants.js";
import type { HandoffResult } from "../engine/handoff.js";
import type { OptimizationResult } from "../engine/optimizer.js";
import type { OrderflowReport } from "../engine/orderflow.js";
import type { SessionSnapshot } from "../engine/session.js";
import type { PoolListResult } from "../types.js";

export interface AnswerInput {
  modeNote?: string;
  symbol: string | null;
  session: SessionSnapshot | null;
  pools: PoolListResult | null;
  orderflow: OrderflowReport | null;
  optimization: OptimizationResult | null;
  poolName?: string | null;
  handoff: HandoffResult | null;
  ask?: string | null;
}

export function composeAnswer(input: AnswerInput): string {
  if (input.ask) {
    return `${input.ask}\n\n${FEE_DISCLAIMER}`;
  }
  const blocks: string[] = [];
  if (input.modeNote) blocks.push(input.modeNote);
  if (input.pools?.dataSource === "fixture" || input.optimization?.dataSource === "fixture") {
    blocks.push("FIXTURE DATA. These figures are synthetic test rows, not live prints.");
  }
  if (input.session && !input.symbol && !input.pools) {
    blocks.push(sessionBlock(input.session));
    blocks.push(FEE_DISCLAIMER);
    return blocks.join("\n\n");
  }
  if (input.session) blocks.push(sessionBlock(input.session));
  if (input.pools && input.pools.pools.length === 0) {
    blocks.push(input.pools.note);
    blocks.push(FEE_DISCLAIMER);
    return blocks.join("\n\n");
  }
  if (input.pools) {
    const top = input.pools.pools
      .slice(0, 5)
      .map((pool) => `${pool.name} · ${pool.dexLabel} · 24h ${usd(pool.volume24hUsd)} · depth ${usd(pool.reserveUsd)} · price ${px(pool.price)}`)
      .join("\n");
    blocks.push(`${input.pools.root} same-stock pools\n${input.pools.note}\n${top}`);
  }
  if (input.orderflow) blocks.push(input.orderflow.explanation);
  if (input.optimization?.recommendation) {
    const poolLine = input.poolName ? `Pool ${input.poolName}. ` : "";
    blocks.push(`${poolLine}${input.optimization.recommendation.rationale}`);
  }
  if (input.handoff) {
    blocks.push(`Review and sign locally:\n${input.handoff.deepLink}\n${input.handoff.unsignedPosition.note}`);
  }
  if (!blocks.some((block) => block.includes(FEE_DISCLAIMER))) blocks.push(FEE_DISCLAIMER);
  return blocks.join("\n\n");
}

function sessionBlock(session: SessionSnapshot): string {
  return [
    `${session.label} (${session.at}).`,
    `Next: ${session.nextTransition.label} at ${session.nextTransition.at}.`,
    `Regular: ${session.schedule.regular}.`,
    `Extended: ${session.schedule.extended}.`,
    `Weekend and overnight: ${session.schedule.weekend_closed}.`,
    session.holidayNote,
  ].join(" ");
}

function usd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value);
}

function px(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return value.toFixed(6);
}
