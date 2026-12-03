import { FEE_DISCLAIMER } from "../constants.js";
import type { DexFamily, PoolSnapshot } from "../types.js";

const FOCUS_FAMILIES: readonly DexFamily[] = ["raydium_clmm", "meteora_dlmm", "orca_whirlpool"];

export interface RankedPool {
  rank: number;
  poolAddress: string;
  name: string;
  dexId: string;
  dexFamily: DexFamily;
  dexLabel: string;
  price: number | null;
  spreadVsParity: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  turnover: number | null;
  volumeShare: number;
  feeTierPct: number | null;
  /** volume × fee rate / depth, when the snapshot publishes a fee tier. */
  feeEfficiency: number | null;
  score: number;
}

export interface OrderflowReport {
  disclaimer: typeof FEE_DISCLAIMER;
  symbol: string;
  root: string;
  poolCount: number;
  pools: RankedPool[];
  winner: RankedPool | null;
  /** Best pool inside Raydium CLMM, Meteora DLMM, and Orca Whirlpool. */
  focusedWinner: RankedPool | null;
  familyLeaders: RankedPool[];
  explanation: string;
}

export function compareOrderflow(symbol: string, root: string, pools: PoolSnapshot[]): OrderflowReport {
  const totalVolume = pools.reduce((sum, pool) => sum + (pool.volume24hUsd ?? 0), 0);
  const totalDepth = pools.reduce((sum, pool) => sum + (pool.reserveUsd ?? 0), 0);
  const turnovers = pools.map((pool) => turnoverOf(pool)).filter((value): value is number => value !== null);
  const maxTurnover = turnovers.length ? Math.max(...turnovers) : 0;

  const ranked = pools.map((pool) => {
    const volume = pool.volume24hUsd;
    const depth = pool.reserveUsd;
    const turnover = turnoverOf(pool);
    const volumeShare = totalVolume > 0 && volume !== null ? volume / totalVolume : 0;
    const normTurnover = turnover !== null && maxTurnover > 0 ? turnover / maxTurnover : 0;
    const depthShare = totalDepth > 0 && depth !== null ? depth / totalDepth : 0;
    const feeRate = pool.feeTierPct === null ? null : pool.feeTierPct / 100;
    const feeEfficiency =
      feeRate !== null && volume !== null && depth !== null && depth > 0 ? (volume * feeRate) / depth : null;
    return {
      rank: 0,
      poolAddress: pool.poolAddress,
      name: pool.name,
      dexId: pool.dexId,
      dexFamily: pool.dexFamily,
      dexLabel: pool.dexLabel,
      price: pool.price,
      spreadVsParity: pool.spreadVsParity,
      reserveUsd: depth,
      volume24hUsd: volume,
      turnover,
      volumeShare,
      feeTierPct: pool.feeTierPct,
      feeEfficiency,
      score: 0.7 * volumeShare + 0.2 * normTurnover + 0.1 * depthShare,
    };
  });

  ranked.sort((a, b) => b.score - a.score || (b.volume24hUsd ?? -1) - (a.volume24hUsd ?? -1) || a.poolAddress.localeCompare(b.poolAddress));
  ranked.forEach((pool, index) => {
    pool.rank = index + 1;
  });

  const winner = ranked[0] ?? null;
  const familyLeaders = FOCUS_FAMILIES.flatMap((family) => {
    const leader = ranked.find((pool) => pool.dexFamily === family);
    return leader ? [leader] : [];
  });
  const focusedWinner = [...familyLeaders].sort((a, b) => a.rank - b.rank)[0] ?? null;

  return {
    disclaimer: FEE_DISCLAIMER,
    symbol,
    root,
    poolCount: ranked.length,
    pools: ranked,
    winner,
    focusedWinner,
    familyLeaders,
    explanation: explain(symbol, root, winner, focusedWinner, ranked),
  };
}

function turnoverOf(pool: PoolSnapshot): number | null {
  if (pool.volume24hUsd === null || pool.reserveUsd === null || pool.reserveUsd <= 0) return null;
  return pool.volume24hUsd / pool.reserveUsd;
}

function explain(symbol: string, root: string, winner: RankedPool | null, focused: RankedPool | null, pools: RankedPool[]): string {
  if (!winner) {
    return `No same-stock ${root} pools were available to rank. ${FEE_DISCLAIMER}`;
  }
  const share = (winner.volumeShare * 100).toFixed(1);
  const volume = formatUsd(winner.volume24hUsd);
  const lead = `${winner.name} on ${winner.dexLabel} (${winner.poolAddress}) leads this scan with ${share}% of observed 24h volume (${volume}). Jupiter and Titan route toward the pool that is filling, and 24h volume is the footprint of that routed flow.`;
  const focus =
    focused && focused.poolAddress !== winner.poolAddress
      ? ` Among Raydium CLMM, Meteora DLMM, and Orca Whirlpool, ${focused.dexLabel} leads (${focused.poolAddress}).`
      : focused
        ? ` That pool is also the leader among Raydium CLMM, Meteora DLMM, and Orca Whirlpool.`
        : "";
  const feesPublished = pools.some((pool) => pool.feeTierPct !== null);
  const efficiency = feesPublished
    ? " Fee efficiency is volume × published fee tier / depth, shown beside each pool."
    : " Fee tiers are absent from these pool snapshots, so venues are compared by depth turnover (24h volume / depth). Where the fee tier matches, a higher turnover is where a position can collect trading fees per dollar of depth.";
  return `${lead}${focus}${efficiency} ${FEE_DISCLAIMER}`;
}

function formatUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value);
}
