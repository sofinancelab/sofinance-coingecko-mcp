import { FEE_DISCLAIMER } from "../constants.js";
import type { Candle, DataSource, SessionId, Timeframe } from "../types.js";
import { classifySession, sessionLabel } from "./session.js";

export interface RangePreset {
  id: string;
  label: string;
  /** Full width in percent of the anchor. 0.30 means ±0.15%. */
  widthPct: number;
}

export const DEFAULT_PRESETS: readonly RangePreset[] = [
  { id: "tight", label: "Tight", widthPct: 0.3 },
  { id: "balanced", label: "Balanced", widthPct: 1 },
  { id: "wide", label: "Wide", widthPct: 3 },
];

const SESSION_IDS: readonly SessionId[] = ["regular", "extended", "overnight_closed", "weekend_closed"];

export interface SessionCoverage {
  timeInRange: number;
  volumeShare: number;
  candleCount: number;
}

export interface SessionSample {
  session: SessionId;
  label: string;
  candleCount: number;
  volume: number;
  volumeShare: number;
  closeP05: number | null;
  closeP50: number | null;
  closeP95: number | null;
  /** (p95 - p05) / p50, in percent. */
  dispersionPct: number | null;
}

export interface PresetEvaluation {
  id: string;
  label: string;
  widthPct: number;
  lowerPrice: number;
  upperPrice: number;
  concentration: number;
  timeInRange: number;
  volumeShare: number;
  sessionVolumeShare: number;
  /** Capital concentration × in-range volume share. */
  feeCapture: number;
  sessionAwareScore: number;
  sessionCoverage: Record<SessionId, SessionCoverage>;
}

export interface OptimizationResult {
  disclaimer: typeof FEE_DISCLAIMER;
  dataSource: DataSource | "derived";
  poolAddress: string | null;
  timeframe: Timeframe;
  candleCount: number;
  volumeBasisNote: string;
  anchor: number;
  anchorMode: "parity" | "traded" | "spot";
  spotPrice: number | null;
  spreadVsParity: number | null;
  currentSession: SessionId;
  currentSessionLabel: string;
  sessions: SessionSample[];
  presets: PresetEvaluation[];
  recommendation: (PresetEvaluation & { rationale: string }) | null;
  formula: string;
  candleSessionRule: string;
}

export interface OptimizeInput {
  candles: Candle[];
  spotPrice?: number | null;
  now: Date;
  presets?: readonly RangePreset[];
  timeframe?: Timeframe;
  poolAddress?: string | null;
  dataSource?: DataSource | "derived";
  volumeBasis?: "usd" | "token";
}

const FORMULA =
  "sessionAwareScore = concentration × (0.55 × full-sample in-range volume share + 0.45 × current-session in-range volume share). concentration = widest candidate width / this width. Relative fee capture efficiency = concentration × in-range volume share.";

export function rangeBounds(anchor: number, widthPct: number): { lower: number; upper: number } {
  const half = widthPct / 200;
  return { lower: anchor * (1 - half), upper: anchor * (1 + half) };
}

export function overlapRatio(low: number, high: number, lower: number, upper: number): number {
  const lo = Math.min(low, high);
  const hi = Math.max(low, high);
  if (hi === lo) return lo >= lower && lo <= upper ? 1 : 0;
  const overlap = Math.min(hi, upper) - Math.max(lo, lower);
  if (overlap <= 0) return 0;
  return overlap / (hi - lo);
}

export function optimizeRanges(input: OptimizeInput): OptimizationResult {
  const presets = [...(input.presets ?? DEFAULT_PRESETS)];
  const currentSession = classifySession(input.now);
  const prepared = prepareCandles(input.candles);
  const spot = input.spotPrice ?? null;
  const base: OptimizationResult = {
    disclaimer: FEE_DISCLAIMER,
    dataSource: input.dataSource ?? "derived",
    poolAddress: input.poolAddress ?? null,
    timeframe: input.timeframe ?? "hour",
    candleCount: prepared.length,
    volumeBasisNote:
      input.volumeBasis === "token"
        ? "Volume weights use token units because USD volume was missing."
        : "Volume weights use USD notional when the candle source provided it.",
    anchor: 1,
    anchorMode: "parity",
    spotPrice: spot,
    spreadVsParity: spot === null ? null : spot - 1,
    currentSession,
    currentSessionLabel: sessionLabel(currentSession),
    sessions: [],
    presets: [],
    recommendation: null,
    formula: FORMULA,
    candleSessionRule: "Each candle is classified by its open time in America/New_York.",
  };
  if (prepared.length === 0 || presets.length === 0) return base;

  const anchorPick = chooseAnchor(prepared, spot);
  base.anchor = anchorPick.anchor;
  base.anchorMode = anchorPick.mode;
  base.sessions = sessionSamples(prepared);

  const widest = Math.max(...presets.map((preset) => preset.widthPct));
  const evaluations = presets.map((preset) => evaluatePreset(preset, prepared, anchorPick.anchor, widest, currentSession));
  evaluations.sort((a, b) => b.sessionAwareScore - a.sessionAwareScore || a.widthPct - b.widthPct);
  base.presets = evaluations;
  const best = evaluations[0];
  if (!best) return base;
  base.recommendation = {
    ...best,
    rationale: buildRationale(best, anchorPick, currentSession, base.sessions),
  };
  return base;
}

function prepareCandles(candles: Candle[]): Candle[] {
  const cleaned: Candle[] = [];
  for (const candle of candles) {
    if (!Number.isFinite(candle.close) || candle.close <= 0) continue;
    if (!Number.isFinite(candle.open) || candle.open <= 0) continue;
    const high = Math.max(candle.high, candle.low, candle.open, candle.close);
    const low = Math.min(candle.high, candle.low, candle.open, candle.close);
    if (!Number.isFinite(high) || !Number.isFinite(low) || low <= 0) continue;
    const timestamp = candle.timestamp > 1e12 ? Math.trunc(candle.timestamp / 1000) : candle.timestamp;
    const volume = Number.isFinite(candle.volume) && candle.volume > 0 ? candle.volume : 0;
    cleaned.push({ timestamp, open: candle.open, high, low, close: candle.close, volume });
  }
  cleaned.sort((a, b) => a.timestamp - b.timestamp);
  return cleaned;
}

function chooseAnchor(candles: Candle[], spot: number | null): { anchor: number; mode: "parity" | "traded" | "spot" } {
  const traded = volumeWeightedMedian(candles.map((candle) => ({ value: candle.close, weight: weightOf(candle, candles) })));
  const live = spot !== null && spot > 0 ? spot : null;
  if (live !== null && traded > 0 && Math.abs(live - traded) / traded > 0.0015) {
    if (Math.abs(live - 1) <= 0.0015) return { anchor: 1, mode: "parity" };
    return { anchor: live, mode: "spot" };
  }
  const reference = live ?? traded;
  if (Math.abs(reference - 1) <= 0.0015) return { anchor: 1, mode: "parity" };
  return { anchor: traded, mode: "traded" };
}

function weightOf(candle: Candle, candles: Candle[]): number {
  const total = candles.reduce((sum, item) => sum + item.volume, 0);
  if (total <= 0) return 1;
  return candle.volume;
}

function volumeWeightedMedian(points: { value: number; weight: number }[]): number {
  const sorted = [...points].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((sum, point) => sum + point.weight, 0);
  if (total <= 0) return sorted[Math.floor(sorted.length / 2)]?.value ?? 1;
  let cumulative = 0;
  for (const point of sorted) {
    cumulative += point.weight;
    if (cumulative >= total / 2) return point.value;
  }
  return sorted[sorted.length - 1]?.value ?? 1;
}

function evaluatePreset(
  preset: RangePreset,
  candles: Candle[],
  anchor: number,
  widest: number,
  currentSession: SessionId,
): PresetEvaluation {
  const { lower, upper } = rangeBounds(anchor, preset.widthPct);
  const concentration = widest / preset.widthPct;
  const totalWeight = totalVolume(candles);
  let inRangeWeight = 0;
  let inRangeCloses = 0;
  const bySession = emptySessionWeights();

  for (const candle of candles) {
    const session = classifySession(new Date(candle.timestamp * 1000));
    const weight = totalWeight > 0 ? candle.volume : 1;
    const ratio = overlapRatio(candle.low, candle.high, lower, upper);
    const bucket = bySession[session];
    bucket.weight += weight;
    bucket.overlap += weight * ratio;
    bucket.closes += 1;
    if (candle.close >= lower && candle.close <= upper) {
      bucket.inClose += 1;
      inRangeCloses += 1;
    }
    inRangeWeight += weight * ratio;
  }

  const volumeShare = totalWeight > 0 ? inRangeWeight / totalWeight : inRangeWeight / candles.length;
  const current = bySession[currentSession];
  const sessionVolumeShare = current.weight > 0 ? current.overlap / current.weight : volumeShare;
  const feeCapture = concentration * volumeShare;
  const sessionAwareScore = concentration * (0.55 * volumeShare + 0.45 * sessionVolumeShare);
  const sessionCoverage = {} as Record<SessionId, SessionCoverage>;
  for (const session of SESSION_IDS) {
    const bucket = bySession[session];
    sessionCoverage[session] = {
      candleCount: bucket.closes,
      timeInRange: bucket.closes > 0 ? bucket.inClose / bucket.closes : 0,
      volumeShare: bucket.weight > 0 ? bucket.overlap / bucket.weight : 0,
    };
  }

  return {
    id: preset.id,
    label: preset.label,
    widthPct: preset.widthPct,
    lowerPrice: lower,
    upperPrice: upper,
    concentration,
    timeInRange: inRangeCloses / candles.length,
    volumeShare,
    sessionVolumeShare,
    feeCapture,
    sessionAwareScore,
    sessionCoverage,
  };
}

interface WeightBucket {
  weight: number;
  overlap: number;
  closes: number;
  inClose: number;
}

function emptySessionWeights(): Record<SessionId, WeightBucket> {
  return {
    regular: { weight: 0, overlap: 0, closes: 0, inClose: 0 },
    extended: { weight: 0, overlap: 0, closes: 0, inClose: 0 },
    overnight_closed: { weight: 0, overlap: 0, closes: 0, inClose: 0 },
    weekend_closed: { weight: 0, overlap: 0, closes: 0, inClose: 0 },
  };
}

function totalVolume(candles: Candle[]): number {
  return candles.reduce((sum, candle) => sum + candle.volume, 0);
}

function sessionSamples(candles: Candle[]): SessionSample[] {
  const groups: Record<SessionId, Candle[]> = { regular: [], extended: [], overnight_closed: [], weekend_closed: [] };
  for (const candle of candles) groups[classifySession(new Date(candle.timestamp * 1000))].push(candle);
  const total = totalVolume(candles);
  return SESSION_IDS.map((session) => {
    const rows = groups[session];
    const volume = rows.reduce((sum, candle) => sum + candle.volume, 0);
    const closes = [...rows.map((candle) => candle.close)].sort((a, b) => a - b);
    const p05 = closes.length ? percentile(closes, 0.05) : null;
    const p50 = closes.length ? percentile(closes, 0.5) : null;
    const p95 = closes.length ? percentile(closes, 0.95) : null;
    const dispersionPct = p05 !== null && p50 !== null && p95 !== null && p50 !== 0 ? ((p95 - p05) / p50) * 100 : null;
    return {
      session,
      label: sessionLabel(session),
      candleCount: rows.length,
      volume,
      volumeShare: total > 0 ? volume / total : rows.length / candles.length,
      closeP05: p05,
      closeP50: p50,
      closeP95: p95,
      dispersionPct,
    };
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0] ?? 0;
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  const low = sorted[lo] ?? 0;
  const high = sorted[hi] ?? low;
  if (lo === hi) return low;
  const weight = index - lo;
  return low * (1 - weight) + high * weight;
}

function buildRationale(
  best: PresetEvaluation,
  anchor: { anchor: number; mode: "parity" | "traded" | "spot" },
  session: SessionId,
  sessions: SessionSample[],
): string {
  const distance = `${((anchor.anchor - 1) * 100).toFixed(3)}% from parity`;
  const anchorText =
    anchor.mode === "parity"
      ? `Anchor is parity ${anchor.anchor.toFixed(6)}.`
      : anchor.mode === "spot"
        ? `Anchor is the live pool price ${anchor.anchor.toFixed(6)}, which sits ${distance}.`
        : `Anchor is the traded median ${anchor.anchor.toFixed(6)}, which sits ${distance}.`;
  const sample = sessions.find((item) => item.session === session);
  const dispersion =
    sample?.dispersionPct != null ? ` Observed ${sessionLabel(session)} close dispersion (p95-p05) is ${sample.dispersionPct.toFixed(3)}% of the median.` : "";
  const choice =
    best.id === "tight"
      ? "The sample stays close to the anchor in this session, so the tighter width keeps capital concentrated."
      : best.id === "wide"
        ? "Prints in this session travel farther from the anchor, so the wider width keeps more volume inside."
        : "The balanced width is the score leader for this session.";
  return [
    `Historical fee-data range optimization selected ${best.label} (${best.widthPct}% width, ${best.lowerPrice.toFixed(6)} to ${best.upperPrice.toFixed(6)}).`,
    anchorText,
    `Time-in-range coverage is ${(best.timeInRange * 100).toFixed(1)}% of closes, and ${(best.volumeShare * 100).toFixed(1)}% of volume overlaps the range.`,
    `Relative fee capture efficiency is ${best.feeCapture.toFixed(3)} (capital concentration ${best.concentration.toFixed(2)} × in-range volume share). Session-aware score is ${best.sessionAwareScore.toFixed(3)}.`,
    `${sessionLabel(session)}.${dispersion} ${choice}`,
    "A position can collect trading fees while price stays inside the range.",
    FEE_DISCLAIMER,
  ].join(" ");
}
