import type { SessionId } from "../types.js";
import { sessionLabel } from "../engine/session.js";

export interface PositionHealth {
  inRange: boolean | null;
  nearRangeEdge: boolean | null;
  offSession: boolean;
  outsideRegularSession: boolean;
  notes: string[];
}

const IN_RANGE_KEYS = new Set(["inRange", "in_range", "isInRange"]);
const EDGE_KEYS = new Set(["nearEdge", "near_edge", "approachingEdge", "nearRangeEdge", "edgeAlert"]);

export function assessPositionHealth(rangeStatus: unknown, session: SessionId): PositionHealth {
  const inRange = readBoolean(rangeStatus, IN_RANGE_KEYS) ?? readStatusPhrase(rangeStatus);
  const nearRangeEdge = readBoolean(rangeStatus, EDGE_KEYS) ?? distanceToEdge(rangeStatus, inRange);
  const offSession = session === "overnight_closed" || session === "weekend_closed";
  const outsideRegularSession = session !== "regular";
  const notes = [sessionNote(session)];
  if (inRange === false) notes.push("On-chain price is outside the position range.");
  else if (inRange === true) notes.push("On-chain price is inside the position range.");
  if (nearRangeEdge === true) notes.push("Price is near a range edge.");
  return { inRange, nearRangeEdge, offSession, outsideRegularSession, notes };
}

function sessionNote(session: SessionId): string {
  switch (session) {
    case "regular":
      return `${sessionLabel(session)}. Cash session is open.`;
    case "extended":
      return `${sessionLabel(session)}. This is outside the regular cash session.`;
    case "overnight_closed":
      return `${sessionLabel(session)}. The cash market is shut until the next extended open.`;
    case "weekend_closed":
      return `${sessionLabel(session)}. The cash market is shut until Monday's extended open.`;
  }
}

function readBoolean(value: unknown, keys: Set<string>): boolean | null {
  let found: boolean | null = null;
  walk(value, 0, (key, entry) => {
    if (found !== null || !keys.has(key)) return;
    if (typeof entry === "boolean") found = entry;
    else if (typeof entry === "string") {
      const text = entry.trim().toLowerCase();
      if (text === "true" || text === "yes") found = true;
      if (text === "false" || text === "no") found = false;
    }
  });
  return found;
}

function readStatusPhrase(value: unknown): boolean | null {
  let found: boolean | null = null;
  walk(value, 0, (key, entry) => {
    if (found !== null || (key !== "status" && key !== "rangeStatus" && key !== "range_status")) return;
    if (typeof entry !== "string" || entry.length > 40) return;
    const text = entry.toLowerCase();
    if (text.includes("out")) found = false;
    else if (text.includes("in")) found = true;
  });
  return found;
}

function distanceToEdge(value: unknown, inRange: boolean | null): boolean | null {
  let near: boolean | null = null;
  const consider = (entry: unknown): void => {
    if (near !== null || typeof entry !== "object" || entry === null || Array.isArray(entry)) return;
    const record = entry as Record<string, unknown>;
    const price = numberOf(record.price ?? record.currentPrice ?? record.poolPrice);
    const lower = numberOf(record.lowerPrice ?? record.minPrice ?? record.priceLower);
    const upper = numberOf(record.upperPrice ?? record.maxPrice ?? record.priceUpper);
    if (price === null || lower === null || upper === null || upper <= lower) return;
    const width = upper - lower;
    const inside = price >= lower && price <= upper;
    if (!inside) {
      near = false;
      return;
    }
    const distance = Math.min(price - lower, upper - price);
    near = distance / width <= 0.1;
  };
  consider(value);
  walk(value, 0, (_key, entry) => consider(entry));
  if (near === null && inRange === false) return false;
  return near;
}

function numberOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function walk(value: unknown, depth: number, visit: (key: string, entry: unknown) => void): void {
  if (depth > 4 || typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const entry of value) walk(entry, depth + 1, visit);
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    visit(key, entry);
    walk(entry, depth + 1, visit);
  }
}
