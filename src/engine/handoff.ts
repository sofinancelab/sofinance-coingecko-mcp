import { FEE_DISCLAIMER, NETWORK, SOFINANCE_APP_URL } from "../constants.js";
import type { SessionId } from "../types.js";

const POOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface HandoffInput {
  poolAddress: string;
  dexId: string;
  dexLabel: string;
  symbol: string;
  poolName?: string;
  lowerPrice: number;
  upperPrice: number;
  rangeWidthPct: number;
  session: SessionId;
  rationale: string;
}

export interface UnsignedPosition {
  network: typeof NETWORK;
  poolAddress: string;
  poolName: string | null;
  dexId: string;
  dexLabel: string;
  symbol: string;
  lowerPrice: number;
  upperPrice: number;
  rangeWidthPct: number;
  session: SessionId;
  rationale: string;
  signing: "unsigned";
  custody: "non-custodial";
  note: string;
}

export interface HandoffResult {
  disclaimer: typeof FEE_DISCLAIMER;
  deepLink: string;
  unsignedPosition: UnsignedPosition;
}

export function isPoolAddress(value: string): boolean {
  return POOL_ADDRESS.test(value);
}

export function buildHandoff(input: HandoffInput): HandoffResult {
  const poolAddress = input.poolAddress.trim();
  if (!isPoolAddress(poolAddress)) {
    throw new Error("Pool address must be a Solana address");
  }
  if (!Number.isFinite(input.lowerPrice) || !Number.isFinite(input.upperPrice) || input.lowerPrice >= input.upperPrice) {
    throw new Error("Price bounds must be finite and lower must sit below upper");
  }
  if (!Number.isFinite(input.rangeWidthPct) || input.rangeWidthPct <= 0) {
    throw new Error("Range width must be a positive percent");
  }
  const url = new URL(SOFINANCE_APP_URL);
  url.searchParams.set("network", NETWORK);
  url.searchParams.set("pool", poolAddress);
  url.searchParams.set("dex", input.dexId);
  url.searchParams.set("symbol", input.symbol);
  url.searchParams.set("lower", input.lowerPrice.toFixed(8));
  url.searchParams.set("upper", input.upperPrice.toFixed(8));
  url.searchParams.set("width_pct", input.rangeWidthPct.toFixed(4));
  url.searchParams.set("session", input.session);

  return {
    disclaimer: FEE_DISCLAIMER,
    deepLink: url.toString(),
    unsignedPosition: {
      network: NETWORK,
      poolAddress,
      poolName: input.poolName ?? null,
      dexId: input.dexId,
      dexLabel: input.dexLabel,
      symbol: input.symbol,
      lowerPrice: input.lowerPrice,
      upperPrice: input.upperPrice,
      rangeWidthPct: input.rangeWidthPct,
      session: input.session,
      rationale: input.rationale,
      signing: "unsigned",
      custody: "non-custodial",
      note: "Review these parameters and sign in your own wallet. This server never handles private keys.",
    },
  };
}
