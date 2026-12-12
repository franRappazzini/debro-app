import { address, getBase58Decoder, isSolanaError, signature, type Slot, type createSolanaRpc } from "@solana/kit";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { object } from "../xstocks/catalog.mts";
import { readonlyAssertionTargets } from "./external-signature.mts";
import { EvidenceFailure } from "./jupiter-simulation.mts";
import { integer, u64 } from "./amounts.mts";
import { decodeV0Transaction, inspectV0Transaction, verifyV0Signatures, type LookupTableSnapshot, type ResolvedTransaction } from "./wire.mts";

import { balanceEffectCommitment, cpiCommitment, finalizedWalletEffects, readFinalizedBalanceEffects } from "./jupiter-balance-effects.mts";
import { inspectManagedTrace, managedBalanceEffects, type ManagedEffects } from "./jupiter-managed-swap.mts";

type Rpc = Pick<ReturnType<typeof createSolanaRpc>, "getGenesisHash" | "getSignaturesForAddress" | "getTransaction" | "getSignatureStatuses">;
export type RecoveryTarget = {
  wallet: string; originalTransaction: string; submittedSlots: readonly (string | null)[];
  firstSlot: string; lastSlot: string;
  balanceEffectCommitment?: string;
  managed?: ManagedEffects;
  lookupTables?: readonly (readonly [string, LookupTableSnapshot])[];
  transfer?: { inputAccount: string; outputAccount: string; nativeOutput: boolean;
    accountSetupLamports: string; userSetupLamports: string;
  };
};
type RecoveryProblem = "rpc-unavailable" | "finality-pending" | "unsupported-response" |
  "incomplete-evidence" | "validation-failed" | "conflicting-finalized-effects";

class RecoveryCheck extends Error {
  readonly problem: RecoveryProblem;

  constructor(problem: RecoveryProblem, reason: string) {
    super(reason);
    this.problem = problem;
  }
}

function isVersionZero(version: unknown) {
  // Kit 5.5.1 upcasts numeric getTransaction fields outside its number allowlist.
  return version === 0 || version === BigInt(0);
}

async function readRpc<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isSolanaError(error)) {
      const { __code: code } = error.context;
      if ([-32603, -32019, -32016, -32014, -32011, -32009, -32007, -32005, -32004, -32001].includes(code) ||
          isSolanaError(error, 8100002) && [408, 429, 500, 502, 503, 504].includes(error.context.statusCode)) {
        throw new RecoveryCheck("rpc-unavailable", "finalized-rpc-unavailable");
      }
    }
    if (error instanceof TypeError || error instanceof DOMException && ["AbortError", "TimeoutError"].includes(error.name)) {
      throw new RecoveryCheck("rpc-unavailable", "finalized-rpc-unavailable");
    }
    if (error instanceof Error && error.message === "Wrong cluster") {
      throw new RecoveryCheck("validation-failed", "Wrong cluster");
    }
    throw new RecoveryCheck("unsupported-response", "unsupported-finalized-rpc-response");
  }
}

function recoveryProblem(error: unknown) {
  return error instanceof RecoveryCheck ? error.problem : "validation-failed";
}

function retryable(problem: RecoveryProblem) {
  return problem === "rpc-unavailable" || problem === "finality-pending";
}

export type RecoveryProgress = {
  problem?: RecoveryProblem;
  before: string | null;
  candidate: { signature: string; slot: string; economics: "matched-balances" | "unverified" } | null;
  pages?: number;
  attempts: number;
  retryAt: number;
  status: "searching" | "scanned" | "conflict" | "incident";
  reported?: { signature: string; attempts: number; retryAt: number; status: "unavailable" }
    | { signature: string; status: "unrelated"; slot: string; reason: string };
  conflict?: { signature: string; slot?: string; reason: string };
};
export const initialRecoveryProgress: RecoveryProgress = {
  before: null, candidate: null, attempts: 0, retryAt: 0, status: "searching",
};

const pageSize = 8;
const maxFailures = 6;
const emptyScanDelayMs = 30_000;
const base58 = getBase58Decoder();

function validateRecoverySigners(target: RecoveryTarget | ExternalSettlementTarget, original: ReturnType<typeof decodeV0Transaction>) {
  const index = original.signers.indexOf(address(target.wallet));
  if (target.submittedSlots.length !== original.signers.length || index < 0 || !target.submittedSlots[index] ||
      (!target.managed && original.message.addressTableLookups?.length)) {
    throw new Error("unsupported-recovery-target");
  }
}

function verifyLoaded(value: unknown, wire: ResolvedTransaction) {
  if (!wire.lookupTableAddresses.length && value == null) return;
  const loaded = object(value);
  for (const kind of ["writable", "readonly"] as const) {
    const keys = loaded[kind];
    if (!Array.isArray(keys) || keys.length !== wire.loadedAddresses[kind].length ||
        keys.some((key, i) => key !== wire.loadedAddresses[kind][i])) throw new Error("changed-finalized-lookups");
  }
}

/** One bounded finalized history page. Persist the result with compare-and-swap before another page. */
export async function discoverManagedOrder(rpc: Rpc, target: RecoveryTarget, progress: RecoveryProgress, now: number): Promise<RecoveryProgress> {
  integer(now, 0);
  if (progress.status !== "searching" || now < progress.retryAt) return progress;
  if ((progress.pages ?? 0) >= 64) return { ...progress, status: "incident" };
  let candidate = progress.candidate;
  try {
    const first = u64(target.firstSlot);
    const last = u64(target.lastSlot);
    const original = decodeV0Transaction(target.originalTransaction);
    const wallet = address(target.wallet);
    validateRecoverySigners(target, original);
    if (first > last) throw new Error("unsupported-recovery-target");
    for (const value of target.submittedSlots) if (value !== null) signature(value);
    const signal = AbortSignal.timeout(8000);
    await readRpc(() => assertRpcNetwork(rpc, walletNetworks.mainnet, signal));
    const before = progress.before === null ? undefined : signature(progress.before);
    const rows = await readRpc(() => rpc.getSignaturesForAddress(wallet, {
      commitment: "finalized", limit: pageSize, before, minContextSlot: first as Slot,
    }).send({ abortSignal: signal }));
    if (!Array.isArray(rows) || rows.length > pageSize) {
      throw new RecoveryCheck("unsupported-response", "invalid-history-page");
    }
    const seen = new Set<string>(before ? [before] : []);
    let previousSlot: bigint | undefined;
    for (const row of rows) {
      const id = signature(row.signature);
      if (seen.has(id) || row.confirmationStatus !== "finalized" ||
          (previousSlot !== undefined && previousSlot < row.slot)) throw new Error("invalid-history-page");
      seen.add(id);
      previousSlot = row.slot;
      if (row.slot < first || row.slot > last) continue;
      const result = await readRpc(() => rpc.getTransaction(id, {
        commitment: "finalized", encoding: "base64", maxSupportedTransactionVersion: 0,
      }).send({ abortSignal: signal }));
      if (!result) throw new RecoveryCheck("finality-pending", "missing-history-transaction");
      if (result.slot !== row.slot || result.transaction?.[1] !== "base64") {
        throw new RecoveryCheck("unsupported-response", "invalid-history-transaction");
      }
      if (!isVersionZero(result.version)) continue;
      const encoded = result.transaction[0];
      const packet = decodeV0Transaction(encoded);
      if (!Buffer.from(packet.messageBytes).equals(original.messageBytes)) continue;
      const signerSlots = packet.slots.map(slot => base58.decode(slot));
      if (signerSlots[0] !== id || packet.slots.some(slot => !slot.some(Boolean))) throw new Error("unverified-history-packet");
      const wire = await inspectV0Transaction(encoded, { feePayer: original.signers[0], signers: original.signers,
        recentBlockhash: original.message.lifetimeToken, lookupTables: new Map(target.lookupTables) });
      const status = await readRpc(() => rpc.getSignatureStatuses([id], { searchTransactionHistory: true }).send({ abortSignal: signal }));
      if (!Array.isArray(status?.value) || status.value.length !== 1) {
        throw new RecoveryCheck("unsupported-response", "invalid-history-status-response");
      }
      const entry = status.value[0];
      if (entry?.confirmationStatus !== "finalized") {
        throw new RecoveryCheck("finality-pending", "unverified-history-finality");
      }
      if (!result.meta || entry.err === undefined || result.meta.err === undefined) {
        throw new RecoveryCheck("incomplete-evidence", "missing-history-metadata");
      }
      if (entry.slot !== row.slot || cpiCommitment(entry.err) !== cpiCommitment(result.meta.err)) {
        return { ...progress, candidate, status: "conflict", problem: "conflicting-finalized-effects",
          conflict: { signature: id, slot: String(row.slot), reason: "contradictory-finalized-metadata" } };
      }
      if (target.submittedSlots.some((slot, i) => slot !== null && slot !== signerSlots[i])) {
        return { ...progress, candidate, status: "conflict", problem: "conflicting-finalized-effects",
          conflict: { signature: id, slot: String(row.slot), reason: "changed-finalized-packet" } };
      }
      if (progress.reported?.status === "unrelated" && progress.reported.signature === id) {
        return { ...progress, candidate, status: "conflict", problem: "conflicting-finalized-effects",
          conflict: { signature: id, slot: String(row.slot), reason: "contradictory-reported-signature" } };
      }
      if (candidate && (candidate.signature !== id || candidate.slot !== String(row.slot))) {
        return { ...progress, candidate, status: "conflict", problem: "conflicting-finalized-effects", conflict: { signature: id, slot: String(row.slot),
          reason: candidate.signature !== id ? "multiple-history-candidates" : "changed-history-candidate-slot" } };
      }
      let economics: NonNullable<RecoveryProgress["candidate"]>["economics"] = "unverified";
      if (!target.managed && target.balanceEffectCommitment && result.meta.err === null) {
        const commitment = balanceEffectCommitment(readFinalizedBalanceEffects(result.meta, wire));
        if (commitment !== target.balanceEffectCommitment) {
          return { ...progress, candidate, status: "conflict", problem: "conflicting-finalized-effects", conflict: { signature: id, slot: String(row.slot), reason: "unexpected-finalized-effects" } };
        }
        economics = "matched-balances";
      }
      candidate = { signature: id, slot: String(row.slot), economics };
    }
    const tail = rows.at(-1);
    const scanned = rows.length < pageSize || (tail !== undefined && tail.slot < first);
    // “Scanned” ends this pass only. It cannot prove a transaction was absent.
    return { ...progress, problem: undefined, before: tail?.signature ?? progress.before, candidate, pages: (progress.pages ?? 0) + 1,
      attempts: 0, retryAt: scanned && !candidate ? now + emptyScanDelayMs : 0, status: scanned ? "scanned" : "searching" };
  } catch (error) {
    // Keep the cursor at the prior page on missing history, rate limits, or partial failure.
    const attempts = progress.attempts + 1;
    const problem = recoveryProblem(error);
    return { ...progress, candidate, attempts, problem, retryAt: now + Math.min(60_000, 1000 * 2 ** attempts),
      status: !retryable(problem) || attempts >= maxFailures ? "incident" : "searching" };
  }
}

export type SettlementTarget = RecoveryTarget & {
  messageCommitment: string; balanceEffectCommitment: string; cpiCommitment: string; feeLamports?: string;
};

class FinalizedMismatch extends Error {
  readonly slot: string;
  readonly unrelated: boolean;

  constructor(reason: string, slot: string, unrelated = false) {
    super(reason);
    this.slot = slot;
    this.unrelated = unrelated;
  }
}

// A fully signed direct submission already identifies the only possible
// transaction. Its finalized signature status supplies the exact slot.
export type ExternalSettlementTarget = Pick<SettlementTarget,
  "wallet" | "originalTransaction" | "submittedSlots" | "lookupTables" | "messageCommitment" | "feeLamports"> & {
  managed: ManagedEffects;
  statuses: Awaited<ReturnType<ReturnType<Rpc["getSignatureStatuses"]>["send"]>>;
};

export async function reconcileManagedOrder(rpc: Rpc, target: SettlementTarget | ExternalSettlementTarget, finalSignature: string) {
  const id = signature(finalSignature);
  const original = decodeV0Transaction(target.originalTransaction);
  validateRecoverySigners(target, original);
  const abortSignal = AbortSignal.timeout(8_000);
  await readRpc(() => assertRpcNetwork(rpc, walletNetworks.mainnet, abortSignal));
  const [result, parsed, statuses] = await readRpc(() => Promise.all([
    rpc.getTransaction(id, { commitment: "finalized", encoding: "base64", maxSupportedTransactionVersion: 0 }).send({ abortSignal }),
    rpc.getTransaction(id, { commitment: "finalized", encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }).send({ abortSignal }),
    "statuses" in target ? target.statuses : rpc.getSignatureStatuses([id], { searchTransactionHistory: true }).send({ abortSignal }),
  ]));
  if (!Array.isArray(statuses?.value) || statuses.value.length !== 1) {
    throw new RecoveryCheck("unsupported-response", "invalid-finalized-status-response");
  }
  const status = statuses.value[0];
  if (!result || !parsed || !status || status.confirmationStatus !== "finalized") {
    throw new RecoveryCheck("finality-pending", "unverified-finalized-execution");
  }
  if (!isVersionZero(result.version) || !isVersionZero(parsed.version) ||
      !Array.isArray(result.transaction) || result.transaction[1] !== "base64" ||
      !Array.isArray(parsed.transaction?.signatures)) {
    throw new RecoveryCheck("unsupported-response", "unverified-finalized-encoding");
  }
  if (!result.meta || !parsed.meta || [status.err, result.meta.err, parsed.meta.err].includes(undefined)) {
    throw new RecoveryCheck("incomplete-evidence", "missing-finalized-metadata");
  }
  const slot = String(result.slot);
  if (result.slot !== parsed.slot || status.slot !== result.slot ||
      cpiCommitment(status.err) !== cpiCommitment(result.meta.err) ||
      cpiCommitment(status.err) !== cpiCommitment(parsed.meta.err)) {
    throw new FinalizedMismatch("contradictory-finalized-metadata", slot);
  }
  const packet = decodeV0Transaction(result.transaction[0]);
  const slots = packet.slots.map(slot => base58.decode(slot));
  if (slots[0] !== id || packet.slots.some(slot => !slot.some(Boolean)) ||
      parsed.transaction.signatures.length !== slots.length ||
      parsed.transaction.signatures.some((slot, i) => slot !== slots[i])) throw new Error("unverified-finalized-packet");
  if (!Buffer.from(packet.messageBytes).equals(original.messageBytes)) {
    await verifyV0Signatures(packet);
    throw new FinalizedMismatch("unrelated-finalized-message", slot, true);
  }
  const wire = await inspectV0Transaction(result.transaction[0], {
    signers: original.signers, feePayer: original.signers[0], recentBlockhash: original.message.lifetimeToken,
    lookupTables: new Map(target.lookupTables),
  });
  if (target.submittedSlots.some((slot, i) => slot !== null && slot !== slots[i]) ||
      "firstSlot" in target && (result.slot < u64(target.firstSlot) || result.slot > u64(target.lastSlot))) {
    throw new FinalizedMismatch("changed-finalized-packet", slot);
  }
  if (target.managed) {
    verifyLoaded(object(result.meta).loadedAddresses, wire);
    const keys = parsed.transaction.message.accountKeys;
    if (keys.length !== wire.accounts.length || keys.some((key, i) => key.pubkey !== wire.accounts[i].address ||
        key.signer !== wire.accounts[i].signer || key.writable !== wire.accounts[i].writable)) {
      throw new FinalizedMismatch("changed-finalized-lookups", slot);
    }
  }
  if ([result.meta, parsed.meta].some(meta => [meta.innerInstructions, meta.preTokenBalances, meta.postTokenBalances,
    meta.preBalances, meta.postBalances].some(field => !Array.isArray(field)))) {
    throw new RecoveryCheck("incomplete-evidence", "missing-finalized-balances-or-trace");
  }
  const effects = readFinalizedBalanceEffects(result.meta, wire);
  const parsedEffects = readFinalizedBalanceEffects(parsed.meta, wire);
  if (wire.messageCommitment !== target.messageCommitment) throw new Error("changed-finalized-message");
  if (effects.status === "failure") {
    const feeOnly = (value: typeof effects) => value.feeLamports === target.feeLamports &&
      // A failed swap can have a CPI trace even though Solana rolls back its effects.
      ("statuses" in target || value.innerInstructions.length === 0) && value.changes.every((change, i) =>
        change.lamports === (i === 0 ? String(-u64(value.feeLamports)) : "0") &&
        JSON.stringify(change.tokenBefore) === JSON.stringify(change.tokenAfter));
    if (!feeOnly(effects) || !feeOnly(parsedEffects)) throw new FinalizedMismatch("unexpected-finalized-failure-effects", slot);
    return { kind: "finalized-failure", signature: id, slot,
      ...(target.managed || ("transfer" in target && target.transfer) ? { feeLamports: effects.feeLamports,
        userNetworkLamports: wire.feePayer === target.wallet ? effects.feeLamports : "0" } : {}) } as const;
  }
  // Optional observation for the portfolio indexer. Financial reconciliation
  // still depends on finalized slots, signatures and exact balance effects.
  const blockTimeMs = result.blockTime === undefined || result.blockTime === null || result.blockTime !== parsed.blockTime
    ? undefined : Number(result.blockTime) * 1000;
  const observation = blockTimeMs !== undefined && Number.isSafeInteger(blockTimeMs) && blockTimeMs > 0 ? { blockTimeMs } : {};
  const portfolioEffects = finalizedWalletEffects(effects, parsedEffects, target.wallet);
  if (target.managed) {
    try {
      // The reviewed /build swap is the last economic instruction. The packet above
      // must match the exact signed bytes authorized before dispatch.
      const targets = "statuses" in target ? readonlyAssertionTargets(wire, target.managed.plan.routeIndex + 1) : undefined;
      const actual = managedBalanceEffects(effects, target.managed, targets);
      const parsedActual = managedBalanceEffects(parsedEffects, target.managed, targets);
      const trace = inspectManagedTrace(parsedEffects.innerInstructions, target.managed.plan, target.managed.terms,
        u64(target.managed.rentLamports), target.managed.size);
      // Variable-output settlement changes the gross credit, fee and net
      // credit, so the original simulation commitment is not an equality
      // target. The authorized terms above bound every economic field, and the
      // two RPC encodings plus the CPI trace must agree independently.
      if (parsedActual.commitment !== actual.commitment ||
          actual.outputCreditAtoms !== parsedActual.outputCreditAtoms ||
          actual.platformFeeAtoms !== parsedActual.platformFeeAtoms ||
          String(trace.netOutputAtoms) !== actual.outputCreditAtoms ||
          String(trace.grossOutputAtoms) !== actual.grossOutputAtoms ||
          String(trace.platformFeeAtoms) !== actual.platformFeeAtoms ||
          (trace.platformFeeAtoms > BigInt(0) && trace.feeDestination !== target.managed.terms.fee?.destination)) {
        throw new Error("unexpected-managed-settlement");
      }
      return { kind: "finalized-success", signature: id, slot, feeLamports: effects.feeLamports, ...actual, ...observation,
        ...(portfolioEffects && { portfolioEffects }) } as const;
    } catch (error) {
      if ("statuses" in target && error instanceof EvidenceFailure) throw error;
      throw new FinalizedMismatch("unexpected-finalized-managed-effects", slot);
    }
  }
  if (!("balanceEffectCommitment" in target) || balanceEffectCommitment(effects) !== target.balanceEffectCommitment ||
      balanceEffectCommitment(parsedEffects) !== target.balanceEffectCommitment ||
      cpiCommitment(parsedEffects.innerInstructions) !== target.cpiCommitment) throw new FinalizedMismatch("unexpected-finalized-effects", slot);
  if (target.transfer) {
    const delta = (account: string) => {
      const change = effects.changes.find(row => row.address === account);
      if (!change) throw new FinalizedMismatch("incomplete-finalized-transfer", slot);
      return u64(change.tokenAfter?.atoms ?? "0") - u64(change.tokenBefore?.atoms ?? "0");
    };
    const output = target.transfer.nativeOutput ? BigInt(effects.changes.find(change => change.address === target.wallet)!.lamports) :
      delta(target.transfer.outputAccount);
    const input = -delta(target.transfer.inputAccount);
    if (input <= BigInt(0) || output <= BigInt(0)) {
      throw new FinalizedMismatch("unexpected-finalized-transfer", slot);
    }
    return { kind: "finalized-success", signature: id, slot, inputDebitAtoms: String(input), outputCreditAtoms: String(output),
      feeLamports: effects.feeLamports, userNetworkLamports: wire.feePayer === target.wallet ? effects.feeLamports : "0",
      accountSetupLamports: target.transfer.accountSetupLamports, userSetupLamports: target.transfer.userSetupLamports, ...observation,
      ...(portfolioEffects && { portfolioEffects }) } as const;
  }
  return { kind: "finalized-success", signature: id, slot: String(result.slot) } as const;
}

/** Advance one bounded recovery step. The caller persists progress before settling. */
export async function advanceManagedRecovery(rpc: Rpc, target: SettlementTarget, history: RecoveryTarget,
  progress: RecoveryProgress, reportedSignature: string | null, knownSignature: string | null, now: number) {
  const pending = (next: RecoveryProgress) => ({ progress: next, finalized: null });
  const conflict = (signature: string, reason: string, slot?: string) =>
    pending({ ...progress, status: "conflict", problem: "conflicting-finalized-effects", conflict: { signature, reason, ...(slot === undefined ? {} : { slot }) } });
  if (progress.status === "conflict" || progress.status === "incident") return pending(progress);

  const incident = (problem: RecoveryProblem) => pending({ ...progress, status: "incident", problem });
  const direct = knownSignature ?? reportedSignature;
  let reported = progress.reported?.signature === direct ? progress.reported : undefined;
  if (direct && reported?.status !== "unrelated" && (!reported || now >= reported.retryAt)) {
    try {
      const finalized = await reconcileManagedOrder(rpc, target, direct);
      if (progress.candidate) {
        if (progress.candidate.signature !== direct) return conflict(direct, "multiple-finalized-candidates", finalized.slot);
        if (progress.candidate.slot !== finalized.slot) return conflict(direct, "changed-history-candidate-slot", finalized.slot);
      }
      if (knownSignature || progress.status === "scanned" || !progress.candidate && !progress.pages) return { progress, finalized };
      if (!progress.candidate) {
        progress = { ...progress, candidate: { signature: direct, slot: finalized.slot,
          economics: finalized.kind === "finalized-success" ? "matched-balances" : "unverified" } };
      }
    } catch (error) {
      if (error instanceof FinalizedMismatch && (knownSignature || !error.unrelated || progress.candidate?.signature === direct)) {
        return conflict(direct, error.message, error.slot);
      }
      const problem = error instanceof FinalizedMismatch ? undefined : recoveryProblem(error);
      if (problem && !retryable(problem)) return incident(problem);
      const attempts = (reported?.attempts ?? 0) + 1;
      reported = error instanceof FinalizedMismatch ? { signature: direct, status: "unrelated", slot: error.slot, reason: error.message } :
        { signature: direct, attempts, retryAt: now + Math.min(60_000, 1000 * 2 ** attempts), status: "unavailable" };
      progress = { ...progress, reported, ...(problem && { problem }) };
    }
  }
  if (knownSignature || direct && reported?.status !== "unrelated" && (reported?.attempts ?? 0) < 3 && !progress.pages) {
    return pending(progress);
  }
  if (progress.status === "searching") return pending(await discoverManagedOrder(rpc, history, progress, now));
  if (!progress.candidate) {
    if (now < progress.retryAt) return pending(progress);
    // An empty finalized page may precede finality. Restart from the newest page,
    // while keeping the cumulative page budget and the original slot window.
    return pending(await discoverManagedOrder(rpc, history, { ...progress, before: null, status: "searching" }, now));
  }
  const candidate = progress.candidate;
  if (candidate.signature === direct || now < progress.retryAt) return pending(progress);
  try {
    const finalized = await reconcileManagedOrder(rpc, { ...target, lastSlot: history.lastSlot }, candidate.signature);
    if (finalized.slot !== candidate.slot) return conflict(candidate.signature, "changed-history-candidate-slot", finalized.slot);
    return { progress, finalized };
  } catch (error) {
    if (error instanceof FinalizedMismatch) return conflict(candidate.signature, error.message, error.slot);
    const problem = recoveryProblem(error);
    if (!retryable(problem)) return incident(problem);
    const attempts = progress.attempts + 1;
    return pending({ ...progress, problem, attempts, retryAt: now + Math.min(60_000, 1000 * 2 ** attempts) });
  }
}
