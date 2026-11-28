import "server-only";

import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  address, blockhash, getSolanaErrorFromTransactionError, signature,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND, type Base64EncodedWireTransaction,
} from "@debro-direct/solana-kit";
import {
  compileUnsignedTransaction, DeBroError, DEVNET_MARKET_ADDRESS, DEVNET_PROGRAM_ID, DEVNET_DSTOCK_MINT,
  DEVNET_DUSDC_MINT, deriveAssociatedTokenAddress, deriveMakerStatePda, deriveVaultPda,
  SPL_TOKEN_PROGRAM_ID, type DeBroRpc,
} from "@debro-direct/sdk";
import { base58Encode } from "./address.mts";
import { assertDevnetRpc, createDevnetRpc } from "./read.mts";
import { checkBalanceEffects, checkInnerEffects, type EffectPlan } from "./trading-effects.mts";
import { classifyFaucetRpcFailure, FaucetRpcHttpError } from "./faucet/payout-diagnostics.mts";
import { buildTradePlan, tradeCommitment } from "./trading-plan.mts";
import type { DirectIntent, TradeReview } from "./trading-intent.mts";
import { assertCompiledTrade, parseUnsignedTrade, verifiedTradeSignature, withCanonicalComputeBudget } from "./trading-wire.mts";

const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
const programData = address("GMWyo2TSZxCmj7g8euFLNrKRMG3FZ1sfvf81J9t1cZwL");
// ProgramData account SHA-256, including the header, confirmed on Devnet at deployment slot 526173678.
const reviewedDeployment = "c23edb021d5a9ce1e176ff52858b92c6ef44c8115e27a2bf0a393c476a721149";
export type TradeRpc = ReturnType<typeof createDevnetRpc>;

export type PreparedTrade = {
  review: TradeReview;
  effects: EffectPlan;
  unsigned: string;
  blockhash: string;
  lastValidBlockHeight: string;
  /** Only present for the verified legacy fallback that still needs two approvals. */
  followUp?: DirectIntent | null;
  finalizedSlot?: string;
  setupId?: string;
  minContextSlot?: string;
};

export class InsufficientSolError extends Error {
  readonly required: bigint;
  readonly available: bigint;
  constructor(required: bigint, available: bigint) {
    super("insufficient-sol");
    this.name = "InsufficientSolError";
    this.required = required;
    this.available = available;
  }
}

export async function checkedTradeRpc(abortSignal?: AbortSignal) {
  const rpc = createDevnetRpc();
  await assertDevnetRpc(rpc, abortSignal);
  const { value: [program, data, ...mints], context } = await rpc.getMultipleAccounts(
    [DEVNET_PROGRAM_ID, programData, DEVNET_DSTOCK_MINT, DEVNET_DUSDC_MINT],
    { encoding: "base64", commitment: tradeCommitment },
  ).send({ abortSignal });
  if (!program?.executable || program.owner !== loader || data?.owner !== loader || data.executable) {
    throw new Error("deployment-mismatch");
  }
  const pointer = Buffer.from(program.data[0], "base64");
  if (pointer.length !== 36 || pointer.readUInt32LE() !== 2 || base58Encode(pointer.subarray(4)) !== programData ||
    createHash("sha256").update(Buffer.from(data.data[0], "base64")).digest("hex") !== reviewedDeployment) {
    throw new Error("deployment-mismatch");
  }
  if (mints.length !== 2 || mints.some(mint => {
    if (!mint || mint.owner !== SPL_TOKEN_PROGRAM_ID || mint.executable) return true;
    const bytes = Buffer.from(mint.data[0], "base64");
    return bytes.length !== 82 || bytes[44] !== 6 || bytes[45] !== 1 || bytes.readUInt32LE(46) !== 0;
  })) throw new Error("invalid-mints");
  return { rpc, minContextSlot: context.slot };
}

/** Addresses that can be derived before any account is read. */
async function snapshotAddresses(wallet: string, intent: DirectIntent) {
  const payer = address(wallet);
  const [makerState, baseAta, quoteAta] = await Promise.all([
    deriveMakerStatePda(DEVNET_MARKET_ADDRESS, payer, DEVNET_PROGRAM_ID),
    deriveAssociatedTokenAddress(payer, DEVNET_DSTOCK_MINT),
    deriveAssociatedTokenAddress(payer, DEVNET_DUSDC_MINT),
  ]);
  const keys: string[] = [DEVNET_MARKET_ADDRESS, makerState.address, baseAta, quoteAta];
  if ("order" in intent) {
    const order = address(intent.order);
    keys.push(order, (await deriveVaultPda(order, DEVNET_PROGRAM_ID)).address);
  }
  return keys;
}

// The SDK's account helpers don't pass minContextSlot. Read all derivable
// accounts once at the same slot, then serve the SDK's base64 reads from that
// snapshot while retaining all SDK account decoders and validation.
export function planRpcAtSlot(
  rpc: TradeRpc, floor: bigint, abortSignal: AbortSignal, keys: readonly string[] = [],
) {
  let lastReadSlot = floor;
  const snapshot = new Map<string, unknown>();
  let snapshotSlot = floor;
  const getAccountInfo = (key: Parameters<TradeRpc["getAccountInfo"]>[0], config: { commitment: typeof tradeCommitment }) => ({
    async send() {
      const id = String(key);
      if (snapshot.has(id)) return { context: { slot: snapshotSlot }, value: snapshot.get(id) };
      const result = await rpc.getAccountInfo(key, { ...config, encoding: "base64", minContextSlot: floor }).send({ abortSignal });
      if (result.context.slot < floor) throw new Error("stale-rpc-state");
      if (result.context.slot > lastReadSlot) lastReadSlot = result.context.slot;
      return result;
    },
  });
  return {
    prefetch: async () => {
      if (!keys.length) return;
      const result = await rpc.getMultipleAccounts(keys as Parameters<TradeRpc["getMultipleAccounts"]>[0], {
        encoding: "base64", commitment: tradeCommitment, minContextSlot: floor,
      }).send({ abortSignal });
      if (result.context.slot < floor) throw new Error("stale-rpc-state");
      snapshotSlot = result.context.slot;
      lastReadSlot = snapshotSlot;
      keys.forEach((key, index) => snapshot.set(key, result.value[index] ?? null));
    },
    scoped: {
      getAccountInfo: getAccountInfo as DeBroRpc["getAccountInfo"],
      getProgramAccounts: rpc.getProgramAccounts,
    } as DeBroRpc,
    lastReadSlot: () => lastReadSlot,
  };
}

type TradePlan = Awaited<ReturnType<typeof buildTradePlan>>;

function isWireLimitError(error: unknown) {
  return error instanceof Error && error.message.includes("1232-byte wire limit");
}

function logAtomicFallback(code: "wire-limit" | "compute-budget", plan: TradePlan) {
  // No wallet, address or transaction data: only the bounded fallback reason.
  console.warn(JSON.stringify({
    event: "debro_direct_trade_atomic_fallback", code, setupAccounts: plan.review.setupAccounts,
  }));
}

async function prepareCandidate(
  rpc: TradeRpc, reads: ReturnType<typeof planRpcAtSlot>, wallet: string, plan: TradePlan,
  abortSignal: AbortSignal,
): Promise<PreparedTrade> {
  if (plan.prepared.setupInstructions.length) throw new Error("unexpected-instructions");
  const instructions = withCanonicalComputeBudget(plan.prepared.instructions);
  const { value: lifetime, context } = await rpc.getLatestBlockhash({
    commitment: tradeCommitment, minContextSlot: reads.lastReadSlot(),
  }).send({ abortSignal });
  if (context.slot < reads.lastReadSlot()) throw new Error("stale-rpc-state");
  const minContextSlot = context.slot;
  const wire = compileUnsignedTransaction({
    prepared: { ...plan.prepared, instructions },
    feePayer: wallet, recentBlockhash: lifetime.blockhash,
    lastValidBlockHeight: lifetime.lastValidBlockHeight,
  });
  const unsigned = Buffer.from(wire.bytes).toString("base64");
  const { message, messageBytes } = parseUnsignedTrade(unsigned, wallet);
  assertCompiledTrade(message, instructions);
  if (message.lifetimeToken !== lifetime.blockhash) throw new Error("invalid-blockhash");
  const [feeResult, solResult, ...rents] = await Promise.all([
    rpc.getFeeForMessage(Buffer.from(messageBytes).toString("base64") as Parameters<TradeRpc["getFeeForMessage"]>[0],
      { commitment: tradeCommitment, minContextSlot }).send({ abortSignal }),
    rpc.getBalance(address(wallet), { commitment: tradeCommitment, minContextSlot }).send({ abortSignal }),
    ...plan.effects.created.map(account =>
      rpc.getMinimumBalanceForRentExemption(BigInt(account.size), { commitment: tradeCommitment }).send({ abortSignal })),
  ]);
  if (feeResult.context.slot < minContextSlot || solResult.context.slot < minContextSlot) throw new Error("stale-rpc-state");
  const fee = feeResult.value;
  const rent = rents.reduce((sum, item) => sum + item, BigInt(0));
  if (fee === null || fee <= BigInt(0) || fee > BigInt(100_000) || rent > BigInt(20_000_000)) throw new Error("fee-unavailable");
  if (solResult.value < fee + rent) throw new InsufficientSolError(fee + rent, solResult.value);
  return {
    unsigned, blockhash: lifetime.blockhash, lastValidBlockHeight: String(lifetime.lastValidBlockHeight),
    minContextSlot: String(minContextSlot),
    followUp: plan.followUp ?? null,
    review: { ...plan.review, fee: String(fee), rent: String(rent), sol: String(solResult.value) },
    effects: { ...plan.effects, created: plan.effects.created.map((account, index) => ({ ...account, rent: String(rents[index]) })) },
  };
}

async function prepareAtSlot(wallet: string, intent: DirectIntent, setupSlot?: bigint): Promise<PreparedTrade> {
  const abortSignal = AbortSignal.timeout(4_000);
  const { rpc, minContextSlot: deploymentSlot } = await checkedTradeRpc(abortSignal);
  const floor = setupSlot !== undefined && setupSlot > deploymentSlot ? setupSlot : deploymentSlot;
  const reads = planRpcAtSlot(rpc, floor, abortSignal, await snapshotAddresses(wallet, intent));
  await reads.prefetch();
  let plan = await buildTradePlan(reads.scoped, wallet, intent, setupSlot !== undefined);
  try {
    const prepared = await prepareCandidate(rpc, reads, wallet, plan, abortSignal);
    await simulateTrade(rpc, minContextSlot(prepared), prepared, "prepare", abortSignal);
    return prepared;
  } catch (error) {
    const code = isWireLimitError(error) ? "wire-limit" :
      error instanceof TradeSimulationError && error.code === "compute-budget-exceeded" ? "compute-budget" : null;
    const hasSetup = Boolean(plan.review.makerState) || plan.review.setupAccounts > 0;
    if (!code || !hasSetup || plan.followUp) throw error;
    logAtomicFallback(code, plan);
    plan = await buildTradePlan(reads.scoped, wallet, intent, setupSlot !== undefined, { legacyFallback: true });
    const fallback = await prepareCandidate(rpc, reads, wallet, plan, abortSignal);
    fallback.review.atomicFallback = code;
    await simulateTrade(rpc, minContextSlot(fallback), fallback, "prepare", abortSignal);
    return fallback;
  }
}

function minContextSlot(prepared: PreparedTrade) {
  const value = BigInt(prepared.minContextSlot ?? "0");
  return value;
}

export function tradeRpcCode(error: unknown) {
  const cause = error instanceof DeBroError && error.code === "RPC_ERROR" ? error.cause : error;
  const code = classifyFaucetRpcFailure(cause);
  if (code === "context-slot-rejected" || cause instanceof Error && cause.message === "stale-rpc-state") {
    return "stale-rpc-state";
  }
  if (code === "rpc-rate-limited" || code === "rpc-timeout") return code;
  if (cause instanceof TypeError && cause.message === "fetch failed" ||
    cause instanceof FaucetRpcHttpError && (cause.statusCode === 408 || cause.statusCode >= 500)) return "rpc-transport";
  return null;
}

export async function prepareTrade(wallet: string, intent: DirectIntent, setupSlot?: bigint): Promise<PreparedTrade> {
  // Bounded backoff is limited to proven transient read/preparation failures.
  for (const delay of [0, 250, 750]) {
    if (delay) await wait(delay);
    try {
      return await prepareAtSlot(wallet, intent, setupSlot);
    } catch (error) {
      const sdkCode = error instanceof DeBroError ? error.code : null;
      const code = tradeRpcCode(error) ?? (sdkCode === "MAKER_STATE_NOT_FOUND" ? "missing-maker-state" :
        sdkCode === "MISSING_TOKEN_ACCOUNT" ? "missing-token-account" : error instanceof Error ? error.message : null);
      const transient = code === "stale-rpc-state" || code === "rpc-rate-limited" || code === "rpc-timeout" ||
        code === "rpc-transport" || code === "missing-maker-state" || code === "missing-token-account";
      if (transient || code === "stale-order" || sdkCode === "ORDER_NOT_FOUND" || sdkCode === "ORDER_NOT_FILLABLE" ||
        sdkCode === "ORDER_EXPIRED" || sdkCode === "INVALID_ORDER_QUANTITY" || sdkCode === "ORDER_NOT_CANCELLABLE") {
        console.warn(JSON.stringify({ event: "debro_direct_trade_preparation", code: transient ? code : "stale-order" }));
      }
      if (delay === 750 || !transient) {
        if (transient) throw new Error(code!);
        throw error;
      }
    }
  }
  throw new Error("trade-unavailable");
}

export type TradeSimulationStage = "prepare" | "authorize" | "submit";

/** Closed, non-sensitive simulation outcome. The public API never sees the raw error. */
export type TradeSimulationCode = "blockhash-expired" | "blockhash-unavailable" | "simulation-failed" |
  "simulation-effects-mismatch" | "simulation-instruction-error" | "compute-budget-exceeded" |
  "insufficient-sol" | "stale-rpc-state" | "rpc-rate-limited" | "rpc-timeout" | "rpc-transport";

export class TradeSimulationError extends Error {
  readonly code: TradeSimulationCode;
  constructor(code: TradeSimulationCode) {
    super(code);
    this.name = "TradeSimulationError";
    this.code = code;
  }
}

const base58Id = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/u;
const decimalHeight = /^(0|[1-9][0-9]{0,19})$/u;

function safeField(value: unknown, pattern: RegExp): string | null {
  return typeof value === "string" && pattern.test(value) ? value : null;
}

function logSimulation(
  stage: TradeSimulationStage, code: TradeSimulationCode, prepared: PreparedTrade,
  evidence: { height: bigint | null; valid: boolean | null },
  instruction?: readonly unknown[],
) {
  // Only fixed codes and public block identifiers/heights. Never transaction
  // bytes, wallets, errors, RPC URLs, tokens or database details.
  console.warn(JSON.stringify({
    event: "debro_direct_trade_simulation",
    stage,
    code,
    blockhash: safeField(prepared.blockhash, base58Id),
    lastValidBlockHeight: safeField(prepared.lastValidBlockHeight, decimalHeight),
    observedBlockHeight: evidence.height === null ? null : String(evidence.height),
    blockhashValid: evidence.valid,
    instructionIndex: boundedInteger(instruction?.[0], 255),
    customError: boundedInteger((instruction?.[1] as { Custom?: unknown } | undefined)?.Custom, 0xffffffff),
  }));
}

function boundedInteger(value: unknown, max: number) {
  if (typeof value !== "number" && typeof value !== "bigint") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 && number <= max ? number : null;
}

function isBlockhashNotFound(error: unknown): boolean {
  if (error === "BlockhashNotFound") return true;
  try {
    return getSolanaErrorFromTransactionError(error as never).context.__code ===
      SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND;
  } catch {
    return false;
  }
}

function isComputeBudgetExceeded(error: unknown): boolean {
  if (error === "ComputationalBudgetExceeded") return true;
  if (!error || typeof error !== "object") return false;
  const instruction = (error as { InstructionError?: readonly unknown[] }).InstructionError;
  return Array.isArray(instruction) && instruction.includes("ComputationalBudgetExceeded");
}

async function lifetimeEvidence(
  rpc: TradeRpc, minContextSlot: Awaited<ReturnType<typeof checkedTradeRpc>>["minContextSlot"],
  prepared: PreparedTrade, abortSignal?: AbortSignal,
) {
  const empty = { height: null as bigint | null, valid: null as boolean | null, expired: false };
  const expiry = safeField(prepared.lastValidBlockHeight, decimalHeight);
  const recent = safeField(prepared.blockhash, base58Id);
  if (expiry === null || recent === null || !safeField(String(minContextSlot), decimalHeight)) return empty;
  try {
    const [height, validity] = await Promise.all([
      rpc.getBlockHeight({ commitment: tradeCommitment, minContextSlot }).send({ abortSignal }),
      rpc.isBlockhashValid(blockhash(recent), { commitment: tradeCommitment, minContextSlot }).send({ abortSignal }),
    ]);
    const observed = typeof height === "bigint" ? height : null;
    const valid = typeof validity.value === "boolean" ? validity.value : null;
    // lastValidBlockHeight is inclusive: only a strictly greater height expires it.
    return { height: observed, valid, expired: observed !== null && observed > BigInt(expiry) && valid === false };
  } catch {
    return empty;
  }
}

export async function simulateTrade(
  rpc: TradeRpc, minContextSlot: Awaited<ReturnType<typeof checkedTradeRpc>>["minContextSlot"],
  prepared: PreparedTrade, stage: TradeSimulationStage, abortSignal = AbortSignal.timeout(4_000),
) {
  const { message } = parseUnsignedTrade(prepared.unsigned, prepared.review.wallet);
  let result;
  try {
    result = await rpc.simulateTransaction(prepared.unsigned as Base64EncodedWireTransaction, {
      encoding: "base64", commitment: tradeCommitment, minContextSlot,
      sigVerify: false, replaceRecentBlockhash: false,
    }).send({ abortSignal });
  } catch (error) {
    const code = tradeRpcCode(error) ?? "simulation-failed";
    logSimulation(stage, code, prepared, { height: null, valid: null });
    throw new TradeSimulationError(code);
  }
  if (result.context.slot < minContextSlot) {
    logSimulation(stage, "stale-rpc-state", prepared, { height: null, valid: null });
    throw new TradeSimulationError("stale-rpc-state");
  }
  if (result.value.err !== null) {
    const err = result.value.err;
    const instruction = typeof err === "object" && "InstructionError" in err && Array.isArray(err.InstructionError)
      ? err.InstructionError : undefined;
    const missingBlockhash = isBlockhashNotFound(err);
    const evidence = await lifetimeEvidence(rpc, minContextSlot, prepared, abortSignal);
    const code: TradeSimulationCode = isComputeBudgetExceeded(err) ? "compute-budget-exceeded" :
      missingBlockhash ? evidence.expired ? "blockhash-expired" : "blockhash-unavailable"
        : instruction ? "simulation-instruction-error"
          : err === "InsufficientFundsForFee" ? "insufficient-sol" : "simulation-failed";
    logSimulation(stage, code, prepared, evidence, instruction);
    throw new TradeSimulationError(code);
  }
  if (!checkBalanceEffects(message.staticAccounts, prepared.review, prepared.effects, result.value)) {
    logSimulation(stage, "simulation-effects-mismatch", prepared, { height: null, valid: null });
    throw new TradeSimulationError("simulation-effects-mismatch");
  }
}

export type SignatureProgress = {
  /** Read-only chain evidence; never a settlement decision on its own. */
  readonly status: "processed" | "confirmed" | "finalized" | null;
  /** The finalized chain has passed the blockhash lifetime with no signature. */
  readonly expired: boolean;
};

export async function readSignatureProgress(txSignature: string, lastValidBlockHeight?: string): Promise<SignatureProgress> {
  const abortSignal = AbortSignal.timeout(3_000);
  const rpc = createDevnetRpc();
  await assertDevnetRpc(rpc, abortSignal);
  const [statuses, height] = await Promise.all([
    rpc.getSignatureStatuses([signature(txSignature)], { searchTransactionHistory: true }).send({ abortSignal }),
    rpc.getBlockHeight({ commitment: "finalized" }).send({ abortSignal }),
  ]);
  const entry = statuses.value[0];
  const observed = entry?.confirmationStatus ?? (entry?.confirmations === null ? "finalized" : null);
  const status = observed === "processed" || observed === "confirmed" || observed === "finalized" ? observed : null;
  const expiry = safeField(lastValidBlockHeight ?? "", decimalHeight);
  return {
    status,
    expired: status === null && typeof height === "bigint" && expiry !== null && height > BigInt(expiry),
  };
}

export async function reconcileTrade(prepared: PreparedTrade, txSignature: string) {
  const abortSignal = AbortSignal.timeout(4_000);
  const { rpc } = await checkedTradeRpc(abortSignal);
  const tx = await rpc.getTransaction(signature(txSignature), {
    encoding: "base64", commitment: "finalized", maxSupportedTransactionVersion: 0,
  }).send({ abortSignal });
  if (!tx?.meta) return null;
  if (tx.version !== 0 || verifiedTradeSignature(tx.transaction[0], prepared.unsigned, prepared.review.wallet) !== txSignature) {
    console.warn(JSON.stringify({ event: "debro_direct_trade_reconciliation", code: "transaction-mismatch" }));
    return null;
  }
  if (tx.meta.err !== null) return { status: "failed" as const };
  const { message } = parseUnsignedTrade(prepared.unsigned, prepared.review.wallet);
  const result = checkBalanceEffects(message.staticAccounts, prepared.review, prepared.effects, tx.meta);
  if (!result || !checkInnerEffects(message.staticAccounts, prepared.review, prepared.effects, result, tx.meta.innerInstructions ?? null)) {
    console.warn(JSON.stringify({ event: "debro_direct_trade_reconciliation", code: "finalized-effects-mismatch" }));
    return null;
  }
  return { status: "finalized" as const, finalizedSlot: String(tx.slot),
    closesOrder: result.closesOrder, refundAtoms: result.refundAtoms };
}
