import "server-only";

import { createHash, createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  getTransferSolInstructionDataDecoder, SYSTEM_PROGRAM_ADDRESS, TRANSFER_SOL_DISCRIMINATOR,
} from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda,
} from "@solana-program/token";
import {
  TRANSACTION_SIZE_LIMIT, address, appendTransactionMessageInstructions, blockhash,
  compileTransactionMessage, createTransactionMessage, getCompiledTransactionMessageCodec,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import {
  SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN, SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND, SOLANA_ERROR__TRANSACTION_ERROR__UNKNOWN,
  getSolanaErrorFromInstructionError, getSolanaErrorFromTransactionError,
  type Base64EncodedWireTransaction, type GetTransactionApiResponseBase64, type Signature,
  type Slot, type TokenBalance, type TransactionVersion,
} from "@debro-direct/solana-kit";
import { base58Decode, base58Encode, isValidSolanaAddress } from "../address.mts";
import { DIRECT_DEVNET_GENESIS_HASH } from "../config.mts";
import type { createDevnetRpc } from "../read.mts";
import { FAUCET_DECIMALS, FAUCET_SOL_LAMPORTS, FAUCET_TOKENS, FAUCET_TOKEN_PROGRAM } from "./amounts.mts";
import {
  buildFaucetPayoutInstructions, type FaucetPayoutInstructions,
  type FaucetPayoutTransferMetadata,
} from "./payout-instructions.mts";
import {
  FAUCET_DISTRIBUTOR_ADDRESS, preflightFaucetPayout, type FaucetPreflightFailureReason,
} from "./payout-preflight.mts";
import {
  classifyFaucetRpcFailureDetailed, logFaucetPayoutDiagnostic, type FaucetPayoutDiagnosticCode,
} from "./payout-diagnostics.mts";

type FaucetPayoutRpc = ReturnType<typeof createDevnetRpc>;
type Lifetime = Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0];
type FinalizedTransaction = GetTransactionApiResponseBase64<TransactionVersion | void>;
type FinalizedMeta = NonNullable<FinalizedTransaction["meta"]>;

const commitment = "confirmed";
const signatureLength = 64;
const messageOffset = 1 + signatureLength;
const u64Max = (BigInt(1) << BigInt(64)) - BigInt(1);
const messageCodec = getCompiledTransactionMessageCodec();
const distributorKey = createPublicKey({
  key: {
    kty: "OKP", crv: "Ed25519",
    x: Buffer.from(base58Decode(FAUCET_DISTRIBUTOR_ADDRESS)!).toString("base64url"),
  },
  format: "jwk",
});

export interface FaucetPayoutSigningRequest {
  readonly messageBytes: Uint8Array;
  readonly genesisHash: string;
  readonly distributor: string;
  readonly recipient: string;
  readonly blockhash: string;
  readonly lastValidBlockHeight: string;
  readonly transfers: readonly Readonly<FaucetPayoutTransferMetadata>[];
  readonly recipientAtasToCreate: readonly string[];
  /** Fixed, never client-selectable; must equal FAUCET_SOL_LAMPORTS. */
  readonly solAmount: string;
}

export interface FaucetPayoutSigner {
  /** Approve this explicit intent and return only the Ed25519 signature over messageBytes. */
  signFaucetPayout(request: FaucetPayoutSigningRequest): Promise<Uint8Array>;
}

export interface FaucetPayoutAttemptRecord {
  readonly signature: string;
  readonly messageHash: string;
  readonly blockhash: string;
  readonly lastValidBlockHeight: string;
}

export interface PreparedFaucetPayoutAttempt extends FaucetPayoutAttemptRecord {
  /** For in-memory use only. Persist only the FaucetPayoutAttemptRecord fields. */
  readonly signedBytes: Uint8Array;
}

/** Safe outcome plus a closed diagnostic code; no error text is propagated. */
export interface FaucetPayoutSubmission {
  readonly outcome: "submitted" | "uncertain";
  readonly diagnostic: FaucetPayoutDiagnosticCode | null;
}

export interface FaucetPayoutReconciliation {
  readonly verdict: "delivered" | "failed" | "uncertain";
  readonly diagnostic: FaucetPayoutDiagnosticCode | null;
}

export type FaucetPayoutPreparation = Readonly<
  | { status: "prepared"; attempt: PreparedFaucetPayoutAttempt }
  | { status: "unavailable"; reason: FaucetPreflightFailureReason | "invalid-lifetime"
      | "invalid-message" | "signing-failed" | "simulation-failed" }
>;

interface PreparedWire {
  readonly rpc: FaucetPayoutRpc;
  readonly lifetime: Lifetime;
  readonly base64: Base64EncodedWireTransaction;
}

const preparedWires = new WeakMap<PreparedFaucetPayoutAttempt, PreparedWire>();

function rpcDeadline() {
  return { abortSignal: AbortSignal.timeout(10_000) };
}

async function checkDevnet(rpc: FaucetPayoutRpc) {
  return await rpc.getGenesisHash().send(rpcDeadline()) === DIRECT_DEVNET_GENESIS_HASH;
}

function isU64(value: unknown): value is bigint {
  return typeof value === "bigint" && value >= BigInt(0) && value <= u64Max;
}

function parseU64(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/u.test(value)) return null;
  const parsed = BigInt(value);
  return isU64(parsed) ? parsed : null;
}

function hashMessage(message: Uint8Array) {
  return createHash("sha256").update(message).digest("hex");
}

function compilePayout(payout: FaucetPayoutInstructions, lifetime: Lifetime) {
  const withPayer = setTransactionMessageFeePayer(
    address(FAUCET_DISTRIBUTOR_ADDRESS), createTransactionMessage({ version: "legacy" }),
  );
  return compileTransactionMessage(appendTransactionMessageInstructions(
    payout.instructions, setTransactionMessageLifetimeUsingBlockhash(lifetime, withPayer),
  ));
}

function hasOnlyDistributorSigner(message: ReturnType<typeof messageCodec.decode>) {
  return message.version === "legacy" && message.header.numSignerAccounts === 1 &&
    message.header.numReadonlySignerAccounts === 0 &&
    message.staticAccounts[0] === FAUCET_DISTRIBUTOR_ADDRESS;
}

interface LifetimeEvidence {
  readonly height: bigint | null;
  readonly valid: boolean | null;
}

/**
 * Authoritative Devnet view of the recorded lifetime; never derived from a
 * local clock. Preparation and submission keep the confirmed commitment;
 * definitive recovery uses finalized evidence to match getTransaction.
 */
async function readLifetime(
  rpc: FaucetPayoutRpc, blockhash: Lifetime["blockhash"], minContextSlot: Slot,
  lifetimeCommitment: "confirmed" | "finalized" = commitment,
): Promise<LifetimeEvidence> {
  const config = { commitment: lifetimeCommitment, minContextSlot } as const;
  const [height, validity] = await Promise.all([
    rpc.getBlockHeight(config).send(rpcDeadline()),
    rpc.isBlockhashValid(blockhash, config).send(rpcDeadline()),
  ]);
  return {
    height: isU64(height) ? height : null,
    valid: isU64(validity.context.slot) && validity.context.slot >= minContextSlot ? validity.value : null,
  };
}

function isFresh(evidence: LifetimeEvidence, lifetime: Lifetime) {
  return evidence.height !== null && evidence.height < lifetime.lastValidBlockHeight && evidence.valid === true;
}

/**
 * Proof that the recorded blockhash can no longer land: the cluster height is
 * past lastValidBlockHeight (which is itself still valid) and the RPC reports
 * the blockhash as invalid.
 */
function isExpired(evidence: LifetimeEvidence, lifetime: Lifetime) {
  return evidence.height !== null && evidence.height > lifetime.lastValidBlockHeight && evidence.valid === false;
}

/** Build from server RPC preflight and simulate before requesting a signature. */
export async function prepareFaucetPayoutAttempt(input: {
  readonly rpc: FaucetPayoutRpc;
  readonly recipient: string;
  readonly signer: FaucetPayoutSigner;
}): Promise<FaucetPayoutPreparation> {
  const { rpc, recipient, signer } = input;
  let reason: Extract<FaucetPayoutPreparation, { status: "unavailable" }>["reason"] = "rpc-failure";
  try {
    const preflight = await preflightFaucetPayout({
      rpc, recipient, distributor: FAUCET_DISTRIBUTOR_ADDRESS,
    });
    if (preflight.status === "unavailable") return preflight;
    const { payout } = preflight;

    reason = "invalid-lifetime";
    const latest = await rpc.getLatestBlockhash({ commitment }).send(rpcDeadline());
    const { slot } = latest.context;
    const { blockhash: recent, lastValidBlockHeight } = latest.value;
    if (!isValidSolanaAddress(recent) || !isU64(lastValidBlockHeight) || !isU64(slot)) {
      return { status: "unavailable", reason };
    }
    const lifetime = { blockhash: blockhash(recent), lastValidBlockHeight };
    if (!isFresh(await readLifetime(rpc, lifetime.blockhash, slot), lifetime)) {
      return { status: "unavailable", reason };
    }

    reason = "invalid-message";
    const compiled = compilePayout(payout, lifetime);
    const message = Buffer.from(messageCodec.encode(compiled));
    if (!hasOnlyDistributorSigner(compiled) || compiled.lifetimeToken !== recent ||
        payout.feePayer !== FAUCET_DISTRIBUTOR_ADDRESS || payout.authority !== FAUCET_DISTRIBUTOR_ADDRESS ||
        payout.genesisHash !== DIRECT_DEVNET_GENESIS_HASH || payout.recipient !== recipient ||
        payout.tokenProgram !== FAUCET_TOKEN_PROGRAM ||
        messageOffset + message.length > TRANSACTION_SIZE_LIMIT) {
      return { status: "unavailable", reason };
    }

    // One signature is a single-byte shortvec count in the legacy wire format.
    // Only a zero-signature wire may reach the RPC before the durable CAS.
    const unsignedWire = Buffer.concat([Buffer.of(1), Buffer.alloc(signatureLength), message]);
    reason = "simulation-failed";
    const simulation = await rpc.simulateTransaction(unsignedWire.toString("base64") as Base64EncodedWireTransaction, {
      encoding: "base64", commitment, minContextSlot: slot,
      sigVerify: false, replaceRecentBlockhash: false,
    }).send(rpcDeadline());
    const simulatedSlot = simulation.context.slot;
    if (simulation.value.err !== null || !isU64(simulatedSlot) || simulatedSlot < slot) {
      logFaucetPayoutDiagnostic({
        stage: "prepare", code: "preflight-rejected",
        blockhash: recent, lastValidBlockHeight: lastValidBlockHeight.toString(),
      });
      return { status: "unavailable", reason };
    }
    // Genesis was verified by preflight and is verified again at submit. The
    // second readLifetime after simulation already proves the lifetime is live;
    // signing is a local, byte-exact operation and cannot change it.
    reason = "signing-failed";
    const expiry = lastValidBlockHeight.toString();
    const signed = await signer.signFaucetPayout(Object.freeze({
      messageBytes: Uint8Array.from(message),
      genesisHash: DIRECT_DEVNET_GENESIS_HASH,
      distributor: FAUCET_DISTRIBUTOR_ADDRESS,
      recipient,
      blockhash: recent,
      lastValidBlockHeight: expiry,
      transfers: Object.freeze(payout.transfers.map((transfer) => Object.freeze({ ...transfer }))),
      recipientAtasToCreate: Object.freeze(
        preflight.recipientAccounts.filter((account) => !account.exists).map((account) => account.derivedAddress),
      ),
      solAmount: FAUCET_SOL_LAMPORTS.toString(),
    }));
    if (!(signed instanceof Uint8Array) || signed.length !== signatureLength) {
      return { status: "unavailable", reason };
    }
    const signature = Buffer.from(signed);
    if (!verify(null, message, distributorKey, signature)) return { status: "unavailable", reason };

    const wire = Buffer.concat([Buffer.of(1), signature, message]);
    const base64 = wire.toString("base64") as Base64EncodedWireTransaction;
    const attempt: PreparedFaucetPayoutAttempt = {
      signature: base58Encode(signature),
      messageHash: hashMessage(message),
      blockhash: recent,
      lastValidBlockHeight: expiry,
      get signedBytes() { return Uint8Array.from(wire); },
    };
    Object.freeze(Object.defineProperty(attempt, "signedBytes", { enumerable: false }));
    preparedWires.set(attempt, { rpc, lifetime, base64 });
    return { status: "prepared", attempt };
  } catch {
    return { status: "unavailable", reason };
  }
}

function uncertainSubmission(code: FaucetPayoutDiagnosticCode): FaucetPayoutSubmission {
  return { outcome: "uncertain", diagnostic: code };
}

/**
 * The caller must hold the durable CAS win for this attempt before calling.
 * A single send is consumed before any RPC; no branch here can rebroadcast.
 */
export async function submitFaucetPayoutAttemptDetailed(
  attempt: PreparedFaucetPayoutAttempt,
  journaledRecord: FaucetPayoutAttemptRecord,
): Promise<FaucetPayoutSubmission> {
  const identity = {
    signature: attempt.signature,
    blockhash: attempt.blockhash,
    lastValidBlockHeight: attempt.lastValidBlockHeight,
  };
  const report = (
    code: FaucetPayoutDiagnosticCode, observedBlockHeight: bigint | null = null, rpcErrorCode: number | null = null,
  ) => {
    logFaucetPayoutDiagnostic({
      stage: "submit", code, rpcErrorCode, ...identity,
      observedBlockHeight: observedBlockHeight === null ? null : observedBlockHeight.toString(),
    });
    return uncertainSubmission(code);
  };
  const prepared = preparedWires.get(attempt);
  if (!prepared) return report("unknown-outcome");
  // Consume before any RPC, including on an expired blockhash or ambiguous send.
  preparedWires.delete(attempt);
  const { rpc, lifetime, base64 } = prepared;
  if (attempt.signature !== journaledRecord.signature || attempt.messageHash !== journaledRecord.messageHash ||
      attempt.blockhash !== journaledRecord.blockhash ||
      attempt.lastValidBlockHeight !== journaledRecord.lastValidBlockHeight) {
    return report("unknown-outcome");
  }
  // Pre-send checks have their own stage. A provider error here (for example a
  // rate-limited block-height read) must never be reported as a send rejection:
  // no signed wire reached the RPC at all.
  let observedBlockHeight: bigint | null = null;
  try {
    if (!await checkDevnet(rpc)) return report("rpc-error");
    // No context-slot floor here either: the simulation slot may belong to a
    // different backend of a load-balanced endpoint and can reject a healthy
    // node with -32016 before the wire is ever sent.
    const lifetimeEvidence = await readLifetime(rpc, lifetime.blockhash, BigInt(0));
    observedBlockHeight = lifetimeEvidence.height;
    if (isExpired(lifetimeEvidence, lifetime)) return report("blockhash-expired", observedBlockHeight);
    if (!isFresh(lifetimeEvidence, lifetime)) return report("unknown-outcome", observedBlockHeight);
  } catch (error) {
    const failure = classifyFaucetRpcFailureDetailed(error);
    // No send happened here, so no send/preflight classification may escape
    // this stage even if the RPC returned an unallowlisted Solana error code.
    const code: FaucetPayoutDiagnosticCode =
      failure.code === "unknown-outcome" || failure.code === "send-rejected" ||
      failure.code === "preflight-rejected"
        ? "rpc-precheck-failed"
        : failure.code;
    return report(code, observedBlockHeight, failure.rpcErrorCode);
  }
  try {
    // A send is *not* a stale-read guard. `minContextSlot` is deliberately
    // omitted here: the simulation slot belongs to a different RPC backend on
    // a load-balanced Devnet endpoint, and requiring the send node to have
    // reached it rejects otherwise-valid signed wires with -32016
    // (MinContextSlotNotReached). Freshness is already proven immediately
    // above by authoritative block-height and blockhash-validity evidence.
    const reportedSignature = await rpc.sendTransaction(base64, {
      encoding: "base64", maxRetries: BigInt(0),
      skipPreflight: false, preflightCommitment: commitment,
    }).send(rpcDeadline());
    return reportedSignature === attempt.signature
      ? { outcome: "submitted", diagnostic: null }
      : report("send-rejected", observedBlockHeight);
  } catch (error) {
    const failure = classifyFaucetRpcFailureDetailed(error);
    return report(failure.code, observedBlockHeight, failure.rpcErrorCode);
  }
}

/** Verdict-only wrapper retained for existing callers. */
export async function submitFaucetPayoutAttempt(
  attempt: PreparedFaucetPayoutAttempt,
  journaledRecord: FaucetPayoutAttemptRecord,
): Promise<"submitted" | "uncertain"> {
  return (await submitFaucetPayoutAttemptDetailed(attempt, journaledRecord)).outcome;
}

function isSingleField(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1;
}

function isUnsignedIntegerWithin(value: unknown, max: number): boolean {
  return typeof value === "bigint" ? value >= BigInt(0) && value <= BigInt(max)
    : typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

function isOnChainError(error: unknown, instructionCount: number, accountCount: number): boolean {
  if (isSingleField(error)) {
    if (Object.hasOwn(error, "InstructionError")) {
      const payload = error.InstructionError;
      if (!Array.isArray(payload) || payload.length !== 2 ||
          !isUnsignedIntegerWithin(payload[0], instructionCount - 1)) return false;
      const [index, cause] = payload;
      if (isSingleField(cause) && Object.hasOwn(cause, "Custom")) {
        return isUnsignedIntegerWithin(cause.Custom, 0xffff_ffff);
      }
      return typeof cause === "string" && cause !== "Custom" &&
        getSolanaErrorFromInstructionError(Number(index), cause).context.__code !== SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN;
    }
    if (Object.hasOwn(error, "DuplicateInstruction")) {
      return isUnsignedIntegerWithin(error.DuplicateInstruction, instructionCount - 1);
    }
    const accountError = Object.hasOwn(error, "InsufficientFundsForRent") ? error.InsufficientFundsForRent
      : Object.hasOwn(error, "ProgramExecutionTemporarilyRestricted") ? error.ProgramExecutionTemporarilyRestricted
      : null;
    return isSingleField(accountError) && Object.hasOwn(accountError, "account_index") &&
      isUnsignedIntegerWithin(accountError.account_index, accountCount - 1);
  }
  if (typeof error !== "string" || error === "InstructionError" || error === "DuplicateInstruction" ||
      error === "InsufficientFundsForRent" || error === "ProgramExecutionTemporarilyRestricted") return false;
  const code = getSolanaErrorFromTransactionError(error).context.__code;
  return code !== SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND &&
    code !== SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED && code !== SOLANA_ERROR__TRANSACTION_ERROR__UNKNOWN;
}

function hasRolledBack(meta: FinalizedMeta, accountCount: number): boolean {
  const { fee, preBalances, postBalances, preTokenBalances, postTokenBalances } = meta;
  // This legacy payout has no durable nonce. A finalized failure can charge the payer
  // its fee, but all other lamport and token effects must have been rolled back.
  return isU64(fee) && Array.isArray(preBalances) && Array.isArray(postBalances) &&
    preBalances.length === accountCount && postBalances.length === accountCount &&
    preBalances.every((before, index) => {
      const after = postBalances[index];
      return isU64(before) && isU64(after) && before - after === (index === 0 ? fee : BigInt(0));
    }) &&
    Array.isArray(preTokenBalances) && Array.isArray(postTokenBalances) &&
    isDeepStrictEqual(preTokenBalances, postTokenBalances);
}

function readTokenAmounts(
  rows: readonly TokenBalance[],
  expected: ReadonlyMap<number, { mint: string; owner: string }>,
): Map<number, bigint> | null {
  const amounts = new Map<number, bigint>();
  for (const row of rows) {
    const index = row.accountIndex;
    const account = expected.get(index);
    const amount = parseU64(row.uiTokenAmount?.amount);
    if (!account || amounts.has(index) || row.mint !== account.mint || row.owner !== account.owner ||
        row.programId !== FAUCET_TOKEN_PROGRAM || row.uiTokenAmount.decimals !== FAUCET_DECIMALS ||
        amount === null) return null;
    amounts.set(index, amount);
  }
  return amounts;
}

function verifyTokenDeltas(
  meta: FinalizedMeta, accounts: readonly string[], payout: FaucetPayoutInstructions, setupAtas: ReadonlySet<string>,
) {
  if (!Array.isArray(meta.preTokenBalances) || !Array.isArray(meta.postTokenBalances) ||
      !Array.isArray(meta.preBalances) || !Array.isArray(meta.postBalances) ||
      meta.preBalances.length !== accounts.length || meta.postBalances.length !== accounts.length) return false;
  const indices = payout.transfers.map((transfer) => ({
    ...transfer, sourceIndex: accounts.indexOf(transfer.source), destinationIndex: accounts.indexOf(transfer.destination),
  }));
  const expected = new Map(indices.flatMap(({ sourceIndex, destinationIndex, mint }) => [
    [sourceIndex, { mint, owner: FAUCET_DISTRIBUTOR_ADDRESS }],
    [destinationIndex, { mint, owner: payout.recipient }],
  ] as const));
  if (expected.has(-1) || expected.size !== payout.transfers.length * 2) return false;

  const pre = readTokenAmounts(meta.preTokenBalances, expected);
  const post = readTokenAmounts(meta.postTokenBalances, expected);
  if (!pre || !post || post.size !== expected.size) return false;

  return indices.every(({ sourceIndex, destinationIndex, destination, atoms }) => {
    const beforeSource = pre.get(sourceIndex);
    const afterSource = post.get(sourceIndex);
    const beforeDestination = pre.get(destinationIndex);
    const afterDestination = post.get(destinationIndex);
    if (beforeSource === undefined || afterSource === undefined || afterDestination === undefined) return false;
    // An exact successful idempotent setup can allocate a prefunded System account.
    const preLamports = meta.preBalances[destinationIndex];
    const postLamports = meta.postBalances[destinationIndex];
    if (beforeDestination === undefined &&
        (!setupAtas.has(destination) || !isU64(preLamports) ||
          !isU64(postLamports) || postLamports === BigInt(0) || postLamports < preLamports)) return false;
    const intended = BigInt(atoms);
    return beforeSource - afterSource === intended &&
      afterDestination - (beforeDestination ?? BigInt(0)) === intended;
  });
}

/**
 * Detect the canonical native leg from the signature-authenticated wire itself.
 * Historical claims created before the SOL addition have no such instruction;
 * their journal hash still matches the message reconstructed without it. A
 * tampered amount, source, destination or extra System instruction is not
 * canonical and is rejected by the byte comparison below.
 */
function findCanonicalSolTransfer(
  compiled: ReturnType<typeof messageCodec.decode>,
  accounts: readonly string[],
  recipient: string,
): boolean {
  const systemIndices = compiled.instructions
    .map((instruction, index) => accounts[instruction.programAddressIndex] === SYSTEM_PROGRAM_ADDRESS ? index : -1)
    .filter((index) => index >= 0);
  if (systemIndices.length !== 1) return false;
  const index = systemIndices[0]!;
  // The builder appends the native transfer after ATA setup and both token transfers.
  if (index !== compiled.instructions.length - 1) return false;
  const instruction = compiled.instructions[index]!;
  if (!Array.isArray(instruction.accountIndices) || instruction.accountIndices.length !== 2) return false;
  const [sourceIndex, destinationIndex] = instruction.accountIndices as [number, number];
  if (sourceIndex !== 0 || accounts[destinationIndex] !== recipient) return false;
  try {
    const decoded = getTransferSolInstructionDataDecoder().decode(instruction.data!);
    return decoded.discriminator === TRANSFER_SOL_DISCRIMINATOR && decoded.amount === FAUCET_SOL_LAMPORTS;
  } catch {
    return false;
  }
}

/** Verify the complete native balance effect, including ATA rent paid by the distributor. */
function verifyNativeDeltas(
  meta: FinalizedMeta,
  accounts: readonly string[],
  recipient: string,
  setupAtas: ReadonlySet<string>,
): boolean {
  const { fee, preBalances, postBalances } = meta;
  if (!isU64(fee) || !Array.isArray(preBalances) || !Array.isArray(postBalances) ||
      preBalances.length !== accounts.length || postBalances.length !== accounts.length) return false;
  const setupIndices = new Set<number>();
  let ataRentTotal = BigInt(0);
  for (const ata of setupAtas) {
    const index = accounts.indexOf(address(ata));
    const before = preBalances[index];
    const after = postBalances[index];
    if (index < 0 || !isU64(before) || !isU64(after) || after < before) return false;
    setupIndices.add(index);
    ataRentTotal += after - before;
  }
  const recipientIndex = accounts.indexOf(address(recipient));
  const beforeRecipient = preBalances[recipientIndex];
  const afterRecipient = postBalances[recipientIndex];
  if (recipientIndex < 0 || !isU64(beforeRecipient) || !isU64(afterRecipient) ||
      afterRecipient - beforeRecipient !== FAUCET_SOL_LAMPORTS) return false;
  const beforeDistributor = preBalances[0];
  const afterDistributor = postBalances[0];
  if (!isU64(beforeDistributor) || !isU64(afterDistributor) ||
      beforeDistributor - afterDistributor !== fee + FAUCET_SOL_LAMPORTS + ataRentTotal) return false;
  // No unrelated account may gain or lose lamports.
  return preBalances.every((before, index) => {
    if (index === 0 || index === recipientIndex || setupIndices.has(index)) return true;
    const after = postBalances[index];
    return isU64(before) && isU64(after) && before === after;
  });
}

async function verifyFinalizedTransaction(
  finalized: FinalizedTransaction,
  recipient: string,
  attempt: FaucetPayoutAttemptRecord,
  expiry: bigint,
): Promise<"delivered" | "failed" | "uncertain"> {
  const [encoded, encoding] = finalized.transaction;
  if (!finalized.meta || !isU64(finalized.slot) || finalized.version !== "legacy" || encoding !== "base64" ||
      typeof encoded !== "string" || encoded.length > Math.ceil(TRANSACTION_SIZE_LIMIT / 3) * 4) return "uncertain";
  const { loadedAddresses } = finalized.meta;
  // Legacy transactions resolve every account from the static message. Some
  // providers return `null` (or omit the field) instead of an empty lookup
  // table, which is not evidence of extra accounts; only real lookups are.
  if (loadedAddresses !== undefined && loadedAddresses !== null &&
      (!Array.isArray(loadedAddresses.readonly) || !Array.isArray(loadedAddresses.writable) ||
       loadedAddresses.readonly.length !== 0 || loadedAddresses.writable.length !== 0)) return "uncertain";
  const wire = Buffer.from(encoded, "base64");
  if (wire.toString("base64") !== encoded || wire.length <= messageOffset ||
      wire.length > TRANSACTION_SIZE_LIMIT || wire[0] !== 1) return "uncertain";
  const message = wire.subarray(messageOffset);
  const signature = wire.subarray(1, messageOffset);
  if (base58Encode(signature) !== attempt.signature || hashMessage(message) !== attempt.messageHash ||
      !verify(null, message, distributorKey, signature)) return "uncertain";
  const compiled = messageCodec.decode(message);
  if (!hasOnlyDistributorSigner(compiled) || compiled.lifetimeToken !== attempt.blockhash) return "uncertain";

  const accounts = compiled.staticAccounts;
  const setupAtas = new Set(compiled.instructions.flatMap((instruction) => {
    const destination = accounts[instruction.accountIndices?.[1] ?? -1];
    return accounts[instruction.programAddressIndex] === ASSOCIATED_TOKEN_PROGRAM_ADDRESS && destination
      ? [destination] : [];
  }));
  const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
  const tokenAccounts = await Promise.all(FAUCET_TOKENS.map(async ({ mint, perClaimAtoms }) => {
    const [source] = await findAssociatedTokenPda({
      owner: address(FAUCET_DISTRIBUTOR_ADDRESS), mint: address(mint), tokenProgram,
    });
    const [destination] = await findAssociatedTokenPda({ owner: address(recipient), mint: address(mint), tokenProgram });
    return {
      // These are instruction-builder inputs for reconstruction, never evidence of token balances.
      source: { mint, address: source, exists: true, owner: FAUCET_DISTRIBUTOR_ADDRESS, balance: perClaimAtoms },
      destination: { mint, address: destination, exists: !setupAtas.has(destination) },
    };
  }));
  const canonicalPayout = await buildFaucetPayoutInstructions({
    distributor: FAUCET_DISTRIBUTOR_ADDRESS, recipient, tokenProgram,
    sourceAccounts: tokenAccounts.map((item) => item.source),
    recipientAccounts: tokenAccounts.map((item) => item.destination),
  });
  const includesSol = findCanonicalSolTransfer(compiled, accounts, recipient);
  // Historical attempts predating the SOL addition are reconciled with the
  // same canonical message minus its final native instruction. No database row
  // is changed and no retroactive SOL is sent.
  const payout = includesSol
    ? canonicalPayout
    : { ...canonicalPayout, instructions: canonicalPayout.instructions.slice(0, -1) };
  const expectedMessage = compilePayout(payout, { blockhash: blockhash(attempt.blockhash), lastValidBlockHeight: expiry });
  if (!message.equals(Buffer.from(messageCodec.encode(expectedMessage)))) return "uncertain";

  const { meta } = finalized;
  if (!Object.hasOwn(meta, "err")) return "uncertain";
  const { err, status } = meta;
  // RPC still sends the deprecated mirror. If present, it must agree with err.
  if (Object.hasOwn(meta, "status") && !isDeepStrictEqual(status, err === null ? { Ok: null } : { Err: err })) {
    return "uncertain";
  }
  if (err === null) {
    return verifyTokenDeltas(meta, accounts, payout, setupAtas) &&
      (!includesSol || verifyNativeDeltas(meta, accounts, recipient, setupAtas)) ? "delivered" : "uncertain";
  }
  return isOnChainError(err, compiled.instructions.length, accounts.length) && hasRolledBack(meta, accounts.length)
    ? "failed" : "uncertain";
}

interface ReconcileInput {
  readonly rpc: FaucetPayoutRpc;
  readonly recipient: string;
  readonly attempt: FaucetPayoutAttemptRecord;
}

/** Only one explicit null is authoritative absence; anything else is inconclusive. */
function hasExplicitMissingSignature(response: { readonly value?: unknown }): boolean {
  return Array.isArray(response.value) && response.value.length === 1 && response.value[0] === null;
}

/**
 * Reconcile a durable identity using finalized evidence, without rebuilding a
 * wire or sending. A missing transaction is only terminal once Devnet also has
 * no signature record and the recorded blockhash has provably expired: after
 * that point the old signature cannot land, so the claim can safely be failed.
 */
export async function reconcileFaucetPayoutAttemptDetailed(
  input: ReconcileInput,
): Promise<FaucetPayoutReconciliation> {
  const identity = {
    signature: input.attempt.signature,
    blockhash: input.attempt.blockhash,
    lastValidBlockHeight: input.attempt.lastValidBlockHeight,
  };
  const hold = (code: FaucetPayoutDiagnosticCode, rpcErrorCode: number | null = null): FaucetPayoutReconciliation => {
    logFaucetPayoutDiagnostic({ stage: "reconcile", code, rpcErrorCode, ...identity });
    return { verdict: "uncertain", diagnostic: code };
  };
  try {
    const { rpc, recipient } = input;
    const { signature, messageHash, blockhash: recent, lastValidBlockHeight } = input.attempt;
    const expiry = parseU64(lastValidBlockHeight);
    if (!isValidSolanaAddress(recipient) || recipient === FAUCET_DISTRIBUTOR_ADDRESS ||
        !isValidSolanaAddress(recent) || expiry === null || expiry === BigInt(0) ||
        typeof messageHash !== "string" || !/^[0-9a-f]{64}$/u.test(messageHash) || typeof signature !== "string" ||
        signature.length < 64 || signature.length > 88 || base58Decode(signature)?.length !== signatureLength ||
        !await checkDevnet(rpc)) return hold("unknown-outcome");

    const rpcSignature = signature as Signature;
    const finalized = await rpc.getTransaction(rpcSignature, {
      encoding: "base64", commitment: "finalized", maxSupportedTransactionVersion: 1,
    }).send(rpcDeadline());
    if (finalized === null) {
      const statuses = await rpc.getSignatureStatuses([rpcSignature], {
        searchTransactionHistory: true,
      }).send(rpcDeadline());
      // Any cluster record, or a malformed/incomplete response, requires
      // finalized transaction evidence before a terminal decision.
      if (!hasExplicitMissingSignature(statuses)) return hold("unknown-outcome");
      const evidence = await readLifetime(rpc, blockhash(recent), BigInt(0), "finalized");
      if (isExpired(evidence, { blockhash: blockhash(recent), lastValidBlockHeight: expiry })) {
        const code: FaucetPayoutDiagnosticCode = "blockhash-expired";
        logFaucetPayoutDiagnostic({
          stage: "reconcile", code, ...identity,
          observedBlockHeight: evidence.height === null ? null : evidence.height.toString(),
        });
        return { verdict: "failed", diagnostic: code };
      }
      return hold("signature-unknown");
    }
    const verdict = await verifyFinalizedTransaction(finalized, recipient, {
      signature, messageHash, blockhash: recent, lastValidBlockHeight,
    }, expiry);
    return verdict === "uncertain" ? hold("unknown-outcome") : { verdict, diagnostic: null };
  } catch (error) {
    const failure = classifyFaucetRpcFailureDetailed(error);
    return hold(failure.code, failure.rpcErrorCode);
  }
}

/** Verdict-only wrapper retained for existing callers. */
export async function reconcileFaucetPayoutAttempt(input: ReconcileInput): Promise<"delivered" | "failed" | "uncertain"> {
  return (await reconcileFaucetPayoutAttemptDetailed(input)).verdict;
}
