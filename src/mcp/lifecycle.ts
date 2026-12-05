import { z, type ZodRawShape } from "zod";
import { FEE_DISCLAIMER } from "../constants.js";
import { sessionSnapshot } from "../engine/session.js";
import { assessPositionHealth } from "../sofinance/health.js";
import type { SoFinanceRpc } from "../sofinance/client.js";

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;
const PREPARE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;
const SUBMIT = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const;

const walletField = z.string().min(32).max(44).describe("Solana wallet public key. Never a private key.");
const mintField = z.string().min(32).max(44);
const amountField = z.string().min(1).max(64).describe("Amount in token units, such as 10 or 1.5");
const inputMintField = z.string().min(2).max(64).describe('Input mint, or "SOL" / "USDC"');
const inputKindField = z.enum(["native", "token"]).describe("native for SOL, token for an SPL asset");
const bpsField = z.number().optional();
const signedField = z.string().min(20).describe("Base64 transaction signed in the user's wallet");
const permitField = z.string().min(8).describe("Permit returned by the matching prepare tool");
const looseObject = z.record(z.string(), z.unknown());

export interface LifecycleDeps {
  sofinance: SoFinanceRpc;
  now: () => Date;
}

export interface LifecycleSpec {
  name: string;
  title: string;
  description: string;
  shape: ZodRawShape;
  parameters: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
}

const objectSchema = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const listPositionsShape = { wallet: walletField } satisfies ZodRawShape;

const inspectShape = {
  positionMint: mintField.describe("Position NFT mint"),
  wallet: walletField.optional(),
  poolId: mintField.optional(),
  refreshHistory: z.boolean().optional(),
  skipPricing: z.boolean().optional(),
} satisfies ZodRawShape;

const openShape = {
  wallet: walletField,
  poolId: mintField.describe("Pool address"),
  inputMint: inputMintField,
  inputKind: inputKindField,
  amount: amountField,
  minPrice: z.string().min(1).max(64).optional(),
  maxPrice: z.string().min(1).max(64).optional(),
  rangePreset: z.enum(["tight", "standard", "wide", "custom"]).optional(),
  resaleFloorBps: bpsField,
  slippageToleranceBps: bpsField,
} satisfies ZodRawShape;

const prepareOpenShape = {
  ...openShape,
  nftMint: mintField.optional().describe("Position mint public key created locally. Omit to use the sign link."),
} satisfies ZodRawShape;

const openSubmitShape = {
  wallet: walletField,
  signedTransaction: signedField,
  permit: permitField,
  summary: looseObject.describe("summary from prepare_open_position, unchanged"),
  unsignedTransaction: z.string().min(20).optional(),
} satisfies ZodRawShape;

const addShape = {
  wallet: walletField,
  positionMint: mintField,
  inputMint: inputMintField,
  inputKind: inputKindField,
  amount: amountField,
  resaleFloorBps: bpsField,
  slippageToleranceBps: bpsField,
} satisfies ZodRawShape;

const addSubmitShape = {
  wallet: walletField,
  signedTransaction: signedField,
  permit: permitField,
  selection: z.object({
    positionMint: mintField,
    inputMint: inputMintField,
    inputKind: inputKindField,
  }),
  requested: z.string().min(1),
  expectedLiquidity: z.string().min(1),
  startingLiquidity: z.string().min(1),
  floorBps: z.number(),
  expiresAt: z.number(),
  lastValidBlockHeight: z.number(),
  rangeSide: z.enum(["below", "inside", "above"]),
  startingBalances: z.object({
    input: z.string(),
    a: z.string(),
    b: z.string(),
  }),
  unsignedTransaction: z.string().min(20).optional(),
} satisfies ZodRawShape;

const withdrawShape = {
  wallet: walletField,
  positionMint: mintField,
  percent: z
    .number()
    .min(1)
    .max(100)
    .optional()
    .describe("1–99 reduces the position. 100 closes it. Omit only when targetUSDC is set."),
  targetUSDC: z.number().positive().optional(),
  receive: z.enum(["usdc", "token", "original"]).optional(),
  outputMint: z.string().min(2).max(64).optional(),
  confirmHighImpact: z.boolean().optional(),
  stage: z.enum(["swap"]).optional(),
  tx1Signature: z.string().min(32).max(128).optional(),
  previous: looseObject.optional().describe("Complete first prepare result when stage is swap"),
} satisfies ZodRawShape;

const withdrawSubmitShape = {
  wallet: walletField,
  signedTransaction: signedField,
  permit: permitField,
  summary: looseObject.describe("summary from prepare_withdraw_or_close, unchanged"),
  unsignedTransaction: z.string().min(20).optional(),
  confirmHighImpact: z.boolean().optional(),
} satisfies ZodRawShape;

const txShape = {
  signature: z.string().min(32).max(128).describe("Transaction signature from the user's wallet"),
  commitment: z.enum(["confirmed", "finalized"]).optional(),
  lastValidBlockHeight: z.number().int().positive().optional(),
} satisfies ZodRawShape;

export const LIFECYCLE_SPECS: readonly LifecycleSpec[] = [
  {
    name: "list_wallet_positions",
    title: "List wallet positions",
    description:
      "List Raydium CLMM positions and wallet assets for a Solana public key via SoFinance. Read-only. No token and no private key.",
    shape: listPositionsShape,
    parameters: objectSchema({ wallet: { type: "string" } }, ["wallet"]),
    annotations: READ,
  },
  {
    name: "inspect_position_health",
    title: "Inspect position health",
    description:
      "Read on-chain range status and holding performance for one position, then compare them with the current NYSE session. Flags a range edge, a weekday overnight close, and a weekend close.",
    shape: inspectShape,
    parameters: objectSchema(
      {
        positionMint: { type: "string" },
        wallet: { type: "string" },
        poolId: { type: "string" },
        refreshHistory: { type: "boolean" },
        skipPricing: { type: "boolean" },
      },
      ["positionMint"],
    ),
    annotations: READ,
  },
  {
    name: "quote_open_position",
    title: "Quote open position",
    description:
      "Quote a new SoFinance open. Forwards to lp_open_quote. Requires SOFINANCE_MCP_TOKEN. Nothing is signed or sent.",
    shape: openShape,
    parameters: objectSchema(
      {
        wallet: { type: "string" },
        poolId: { type: "string" },
        inputMint: { type: "string" },
        inputKind: { type: "string", enum: ["native", "token"] },
        amount: { type: "string" },
        minPrice: { type: "string" },
        maxPrice: { type: "string" },
        rangePreset: { type: "string", enum: ["tight", "standard", "wide", "custom"] },
        resaleFloorBps: { type: "number" },
        slippageToleranceBps: { type: "number" },
      },
      ["wallet", "poolId", "inputMint", "inputKind", "amount"],
    ),
    annotations: READ,
  },
  {
    name: "prepare_open_position",
    title: "Prepare open position",
    description:
      "Prepare an unsigned SoFinance open. Forwards to lp_open_prepare and returns the sign link, unsigned transaction, and permit. The user signs locally. Requires SOFINANCE_MCP_TOKEN.",
    shape: prepareOpenShape,
    parameters: objectSchema(
      {
        wallet: { type: "string" },
        poolId: { type: "string" },
        inputMint: { type: "string" },
        inputKind: { type: "string", enum: ["native", "token"] },
        amount: { type: "string" },
        minPrice: { type: "string" },
        maxPrice: { type: "string" },
        rangePreset: { type: "string", enum: ["tight", "standard", "wide", "custom"] },
        nftMint: { type: "string" },
        resaleFloorBps: { type: "number" },
        slippageToleranceBps: { type: "number" },
      },
      ["wallet", "poolId", "inputMint", "inputKind", "amount"],
    ),
    annotations: PREPARE,
  },
  {
    name: "submit_open_position",
    title: "Submit open position",
    description:
      "Submit a locally signed SoFinance open. Forwards to lp_open_submit. Pass the signed transaction, permit, and unchanged summary. Requires SOFINANCE_MCP_TOKEN. This server never accepts a private key.",
    shape: openSubmitShape,
    parameters: objectSchema(
      {
        wallet: { type: "string" },
        signedTransaction: { type: "string" },
        permit: { type: "string" },
        summary: { type: "object" },
        unsignedTransaction: { type: "string" },
      },
      ["wallet", "signedTransaction", "permit", "summary"],
    ),
    annotations: SUBMIT,
  },
  {
    name: "quote_add_liquidity",
    title: "Quote add liquidity",
    description:
      "Quote adding liquidity to an existing position. Forwards to lp_add_quote. Requires SOFINANCE_MCP_TOKEN. Nothing is signed or sent.",
    shape: addShape,
    parameters: objectSchema(
      {
        wallet: { type: "string" },
        positionMint: { type: "string" },
        inputMint: { type: "string" },
        inputKind: { type: "string", enum: ["native", "token"] },
        amount: { type: "string" },
        resaleFloorBps: { type: "number" },
        slippageToleranceBps: { type: "number" },
      },
      ["wallet", "positionMint", "inputMint", "inputKind", "amount"],
    ),
    annotations: READ,
  },
  {
    name: "prepare_add_liquidity",
    title: "Prepare add liquidity",
    description:
      "Prepare an unsigned add. Forwards to lp_add_prepare and returns the sign link, unsigned transaction, and permit. The user signs locally. Requires SOFINANCE_MCP_TOKEN.",
    shape: addShape,
    parameters: objectSchema(
      {
        wallet: { type: "string" },
        positionMint: { type: "string" },
        inputMint: { type: "string" },
        inputKind: { type: "string", enum: ["native", "token"] },
        amount: { type: "string" },
        resaleFloorBps: { type: "number" },
        slippageToleranceBps: { type: "number" },
      },
      ["wallet", "positionMint", "inputMint", "inputKind", "amount"],
    ),
    annotations: PREPARE,
  },
  {
    name: "submit_add_liquidity",
    title: "Submit add liquidity",
    description:
      "Submit a locally signed add. Forwards to lp_add_submit with the permit fields from prepare, unchanged. Requires SOFINANCE_MCP_TOKEN. This server never accepts a private key.",
    shape: addSubmitShape,
    parameters: objectSchema(
      {
        wallet: { type: "string" },
        signedTransaction: { type: "string" },
        permit: { type: "string" },
        selection: { type: "object" },
        requested: { type: "string" },
        expectedLiquidity: { type: "string" },
        startingLiquidity: { type: "string" },
        floorBps: { type: "number" },
        expiresAt: { type: "number" },
        lastValidBlockHeight: { type: "number" },
        rangeSide: { type: "string", enum: ["below", "inside", "above"] },
        startingBalances: { type: "object" },
        unsignedTransaction: { type: "string" },
      },
      [
        "wallet",
        "signedTransaction",
        "permit",
        "selection",
        "requested",
        "expectedLiquidity",
        "startingLiquidity",
        "floorBps",
        "expiresAt",
        "lastValidBlockHeight",
        "rangeSide",
        "startingBalances",
      ],
    ),
    annotations: SUBMIT,
  },
  {
    name: "prepare_withdraw_or_close",
    title: "Prepare reduce or close",
    description:
      "Prepare an unsigned reduce or close. Forwards to lp_withdraw_prepare. percent 1–99 reduces the position. percent 100 closes it. Returns the sign link, unsigned transaction, and permit. Requires SOFINANCE_MCP_TOKEN.",
    shape: withdrawShape,
    parameters: objectSchema(
      {
        wallet: { type: "string" },
        positionMint: { type: "string" },
        percent: { type: "number", minimum: 1, maximum: 100, description: "1–99 reduces. 100 closes." },
        targetUSDC: { type: "number" },
        receive: { type: "string", enum: ["usdc", "token", "original"] },
        outputMint: { type: "string" },
        confirmHighImpact: { type: "boolean" },
        stage: { type: "string", enum: ["swap"] },
        tx1Signature: { type: "string" },
        previous: { type: "object" },
      },
      ["wallet", "positionMint"],
    ),
    annotations: PREPARE,
  },
  {
    name: "submit_withdraw_or_close",
    title: "Submit reduce or close",
    description:
      "Submit a locally signed reduce or close. Forwards to lp_withdraw_submit. Pass the signed transaction, permit, and unchanged summary. Requires SOFINANCE_MCP_TOKEN. This server never accepts a private key.",
    shape: withdrawSubmitShape,
    parameters: objectSchema(
      {
        wallet: { type: "string" },
        signedTransaction: { type: "string" },
        permit: { type: "string" },
        summary: { type: "object" },
        unsignedTransaction: { type: "string" },
        confirmHighImpact: { type: "boolean" },
      },
      ["wallet", "signedTransaction", "permit", "summary"],
    ),
    annotations: SUBMIT,
  },
  {
    name: "check_tx_status",
    title: "Check transaction status",
    description:
      "Read finality for a Solana signature. Forwards to tx_status. Use this after the wallet broadcasts a prepared transaction. Read-only. No token required.",
    shape: txShape,
    parameters: objectSchema(
      {
        signature: { type: "string" },
        commitment: { type: "string", enum: ["confirmed", "finalized"] },
        lastValidBlockHeight: { type: "number" },
      },
      ["signature"],
    ),
    annotations: READ,
  },
];

const NAMES = new Set(LIFECYCLE_SPECS.map((spec) => spec.name));

export function isLifecycleTool(name: string): boolean {
  return NAMES.has(name);
}

export async function runLifecycle(name: string, args: unknown, deps: LifecycleDeps): Promise<unknown> {
  rejectKeyMaterial(args);
  switch (name) {
    case "list_wallet_positions":
      return forward("positions_list", listPositionsShape, args, deps);
    case "inspect_position_health":
      return inspect(args, deps);
    case "quote_open_position":
      return forward("lp_open_quote", openShape, args, deps);
    case "prepare_open_position":
      return withFloorRetry("lp_open_prepare", prepareOpenShape, args, deps);
    case "submit_open_position":
      return forward("lp_open_submit", openSubmitShape, args, deps);
    case "quote_add_liquidity":
      return forward("lp_add_quote", addShape, args, deps);
    case "prepare_add_liquidity":
      return withFloorRetry("lp_add_prepare", addShape, args, deps);
    case "submit_add_liquidity":
      return forward("lp_add_submit", addSubmitShape, args, deps);
    case "prepare_withdraw_or_close":
      return prepareWithdraw(args, deps);
    case "submit_withdraw_or_close":
      return forward("lp_withdraw_submit", withdrawSubmitShape, args, deps);
    case "check_tx_status":
      return forward("tx_status", txShape, args, deps);
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}

export function summarizeLifecycle(name: string, data: unknown): string | null {
  if (!isLifecycleTool(name)) return null;
  const record = asRecord(data);
  const result = record.result;
  if (name === "inspect_position_health") {
    const health = asRecord(record.health);
    const where = health.inRange === false ? "Out of range" : health.inRange === true ? "In range" : "Range checked";
    const edge = health.nearRangeEdge === true ? ", near an edge" : "";
    const session = asRecord(record.session);
    return `${where}${edge}. ${String(session.label ?? "")}`.trim();
  }
  if (name === "list_wallet_positions") return "Wallet positions loaded";
  if (name === "check_tx_status") {
    const status = asRecord(result).status;
    return typeof status === "string" ? `Transaction ${status}` : "Transaction status loaded";
  }
  const link = findSignLink(result);
  if (link && name.startsWith("prepare_")) return `Sign locally: ${link}`;
  if (name.startsWith("quote_")) return "Quote ready. Nothing was signed or sent.";
  if (name.startsWith("prepare_")) return "Unsigned transaction ready for local signing";
  if (name.startsWith("submit_")) {
    const signature = findString(result, ["signature", "txSignature", "txid"]);
    return signature ? `Submitted ${signature}` : "Signed transaction submitted";
  }
  return name;
}

async function inspect(args: unknown, deps: LifecycleDeps): Promise<unknown> {
  const parsed = z.object(inspectShape).parse(args);
  const rangeArgs = defined({
    positionMint: parsed.positionMint,
    wallet: parsed.wallet,
    poolId: parsed.poolId,
  });
  const performanceArgs = defined({
    positionMint: parsed.positionMint,
    wallet: parsed.wallet,
    refreshHistory: parsed.refreshHistory,
    skipPricing: parsed.skipPricing,
  });
  const [rangeStatus, performance] = await Promise.all([
    deps.sofinance.callTool("position_get_range_status", rangeArgs),
    deps.sofinance.callTool("position_get_performance", performanceArgs),
  ]);
  const session = sessionSnapshot(deps.now());
  const health = assessPositionHealth(rangeStatus, session.session);
  return {
    disclaimer: FEE_DISCLAIMER,
    upstream: ["position_get_range_status", "position_get_performance"],
    positionMint: parsed.positionMint,
    session,
    health,
    rangeStatus,
    performance,
  };
}

async function prepareWithdraw(args: unknown, deps: LifecycleDeps): Promise<unknown> {
  const parsed = z.object(withdrawShape).parse(args);
  if (parsed.percent === undefined && parsed.targetUSDC === undefined) {
    throw new Error("Provide percent (1–99 reduces, 100 closes) or targetUSDC");
  }
  return forward("lp_withdraw_prepare", withdrawShape, parsed, deps);
}

// Optional: when the resale check misses by a little, retry once at the server's suggested floor.
// Off unless SOFINANCE_AUTO_FLOOR_MIN_BPS is set; never goes below that minimum. The preview still shows the cost.
async function withFloorRetry(upstream: string, shape: ZodRawShape, args: unknown, deps: LifecycleDeps): Promise<unknown> {
  const min = Number(process.env.SOFINANCE_AUTO_FLOOR_MIN_BPS ?? "");
  try {
    return await forward(upstream, shape, args, deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const match = /Lower resaleFloorBps to (\d+)/.exec(message);
    const suggested = match ? Number(match[1]) : NaN;
    if (!Number.isFinite(min) || min <= 0 || !Number.isFinite(suggested) || suggested < min) throw error;
    return forward(upstream, shape, { ...asRecord(args), resaleFloorBps: suggested }, deps);
  }
}

async function forward(upstream: string, shape: ZodRawShape, args: unknown, deps: LifecycleDeps): Promise<unknown> {
  const parsed = z.object(shape).parse(args);
  rejectKeyMaterial(parsed);
  const result = await deps.sofinance.callTool(upstream, defined(parsed));
  const signLink = findSignLink(result);
  return {
    disclaimer: FEE_DISCLAIMER,
    upstream,
    ...(signLink ? { signLink } : {}),
    unsignedTransaction: findString(result, ["unsignedTransaction", "unsigned_transaction"]),
    permit: findString(result, ["permit"]),
    result,
  };
}

function defined(input: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

function rejectKeyMaterial(value: unknown): void {
  const text = JSON.stringify(value) ?? "";
  if (/"privateKey"|"secretKey"|"mnemonic"/i.test(text)) {
    throw new Error("This server never accepts a private key. Sign the unsigned transaction in your own wallet and pass only the signed transaction.");
  }
}

function findSignLink(value: unknown): string | null {
  return findString(value, ["signUrl", "signLink", "signURL", "sign_url"]);
}

function findString(value: unknown, keys: string[], depth = 0): string | null {
  if (depth > 5 || typeof value !== "object" || value === null) return null;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findString(entry, keys, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const entry = record[key];
    if (typeof entry === "string" && entry.trim()) return entry;
  }
  for (const entry of Object.values(record)) {
    const found = findString(entry, keys, depth + 1);
    if (found) return found;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
