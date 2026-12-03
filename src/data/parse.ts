import type { DataSource, DexFamily, PoolSnapshot } from "../types.js";
import { pairRoot, parsePoolName } from "./symbols.js";

export interface DexInfo {
  family: DexFamily;
  label: string;
}

/**
 * GeckoTerminal files Meteora DLMM pools under dex id "meteora"
 * (and "meteora-dlmm-pro"). DAMM is a separate id and stays "other".
 * Orca whirlpool pools use dex id "orca".
 */
export function classifyDex(dexId: string): DexInfo {
  const id = dexId.trim().toLowerCase();
  if (id === "raydium-clmm") return { family: "raydium_clmm", label: "Raydium CLMM" };
  if (id === "meteora" || id === "meteora-dlmm-pro") return { family: "meteora_dlmm", label: "Meteora DLMM" };
  if (id === "orca" || id === "whirlpool") return { family: "orca_whirlpool", label: "Orca Whirlpool" };
  if (id === "raydium") return { family: "other", label: "Raydium" };
  if (id.startsWith("meteora")) return { family: "other", label: "Meteora" };
  if (!id) return { family: "other", label: "Unknown venue" };
  return { family: "other", label: dexId };
}

export function readNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function mintFromRelationId(id: string | undefined): string {
  if (!id) return "";
  const prefix = "solana_";
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readFeePct(attributes: Record<string, unknown>, name: string): number | null {
  const raw = attributes.pool_fee_percentage;
  if (raw !== null && raw !== undefined && raw !== "") {
    const n = readNumber(raw);
    if (n !== null && n >= 0 && n < 100) return n;
  }
  const match = /(\d+(?:\.\d+)?)\s*%/.exec(name);
  if (!match?.[1]) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function nestedNumber(value: unknown, key: string): number | null {
  if (!isRecord(value)) return null;
  return readNumber(value[key]);
}

export interface ParsedPoolDraft {
  poolAddress: string;
  name: string;
  dexId: string;
  baseAddress: string;
  quoteAddress: string;
  baseSymbol: string;
  quoteSymbol: string;
  price: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  feeTierPct: number | null;
  priceChange24hPct: number | null;
}

export function parsePoolResource(resource: unknown): ParsedPoolDraft | null {
  if (!isRecord(resource)) return null;
  const attributes = isRecord(resource.attributes) ? resource.attributes : null;
  if (!attributes) return null;
  const address = typeof attributes.address === "string" ? attributes.address : "";
  const name = typeof attributes.name === "string" ? attributes.name : "";
  if (!address || !name) return null;
  const symbols = parsePoolName(name);
  if (!symbols) return null;
  const relationships = isRecord(resource.relationships) ? resource.relationships : {};
  const dexRel = isRecord(relationships.dex) ? relationships.dex : {};
  const dexData = isRecord(dexRel.data) ? dexRel.data : {};
  const baseRel = isRecord(relationships.base_token) ? relationships.base_token : {};
  const quoteRel = isRecord(relationships.quote_token) ? relationships.quote_token : {};
  const baseData = isRecord(baseRel.data) ? baseRel.data : {};
  const quoteData = isRecord(quoteRel.data) ? quoteRel.data : {};
  const dexId = typeof dexData.id === "string" ? dexData.id : "";
  return {
    poolAddress: address,
    name,
    dexId,
    baseAddress: mintFromRelationId(typeof baseData.id === "string" ? baseData.id : ""),
    quoteAddress: mintFromRelationId(typeof quoteData.id === "string" ? quoteData.id : ""),
    baseSymbol: symbols.base,
    quoteSymbol: symbols.quote,
    price: readNumber(attributes.base_token_price_quote_token),
    reserveUsd: readNumber(attributes.reserve_in_usd),
    volume24hUsd: nestedNumber(attributes.volume_usd, "h24"),
    feeTierPct: readFeePct(attributes, name),
    priceChange24hPct: nestedNumber(attributes.price_change_percentage, "h24"),
  };
}

export function toSnapshot(draft: ParsedPoolDraft, dataSource: DataSource, fetchedAt: string): PoolSnapshot | null {
  const root = pairRoot(draft.baseSymbol, draft.quoteSymbol);
  if (!root) return null;
  const dex = classifyDex(draft.dexId);
  const price = draft.price;
  return {
    dataSource,
    network: "solana",
    poolAddress: draft.poolAddress,
    name: draft.name,
    dexId: draft.dexId,
    dexFamily: dex.family,
    dexLabel: dex.label,
    baseSymbol: draft.baseSymbol,
    quoteSymbol: draft.quoteSymbol,
    rootSymbol: root,
    baseAddress: draft.baseAddress,
    quoteAddress: draft.quoteAddress,
    price,
    spreadVsParity: price === null ? null : price - 1,
    reserveUsd: draft.reserveUsd,
    volume24hUsd: draft.volume24hUsd,
    feeTierPct: draft.feeTierPct,
    priceChange24hPct: draft.priceChange24hPct,
    fetchedAt,
  };
}

export interface ParsedCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export function parseOhlcvList(payload: unknown): ParsedCandle[] {
  if (!isRecord(payload)) return [];
  const data = isRecord(payload.data) ? payload.data : null;
  const attributes = data && isRecord(data.attributes) ? data.attributes : null;
  const list = attributes?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  const candles: ParsedCandle[] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const timestamp = readNumber(row[0]);
    const open = readNumber(row[1]);
    const high = readNumber(row[2]);
    const low = readNumber(row[3]);
    const close = readNumber(row[4]);
    const volume = readNumber(row[5]);
    if (
      timestamp === null ||
      open === null ||
      high === null ||
      low === null ||
      close === null ||
      volume === null
    ) {
      continue;
    }
    if (close <= 0 || open <= 0) continue;
    candles.push({ timestamp, open, high, low, close, volume });
  }
  return candles;
}

export function extractResources(payload: unknown): unknown[] {
  if (!isRecord(payload)) return [];
  if (Array.isArray(payload.data)) return payload.data;
  if (isRecord(payload.data)) return [payload.data];
  return [];
}
