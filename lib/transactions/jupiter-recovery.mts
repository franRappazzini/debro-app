import { createHash } from "node:crypto";
import { address, getBase58Decoder, signature, type Slot, type createSolanaRpc } from "@solana/kit";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { object } from "../xstocks/catalog.mts";
import { integer, u64 } from "./amounts.mts";
import { decodeV0Transaction, inspectV0Transaction, verifyV0Signatures, type LookupTableSnapshot, type ResolvedTransaction } from "./wire.mts";

import { managedBalanceEffects, validateManagedTrace, type ManagedEffects } from "./jupiter-managed-swap.mts";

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
export type RecoveryProgress = {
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

function validateRecoverySigners(target: RecoveryTarget, original: ReturnType<typeof decodeV0Transaction>) {
  const index = original.signers.indexOf(address(target.wallet));
  if (target.submittedSlots.length !== original.signers.length || index < 0 || !target.submittedSlots[index] ||
      (!target.managed && (![2, 3].includes(original.signers.length) || index !== original.signers.length - 1 ||
        original.message.addressTableLookups?.length)) || (target.managed && ![1, 2].includes(original.signers.length))) {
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
  const first = u64(target.firstSlot);
  const last = u64(target.lastSlot);
  const original = decodeV0Transaction(target.originalTransaction);
  const wallet = address(target.wallet);
  validateRecoverySigners(target, original);
  if (first > last) throw new Error("unsupported-recovery-target");
  for (const value of target.submittedSlots) if (value !== null) signature(value);
  const signal = AbortSignal.timeout(8000);
  let candidate = progress.candidate;
  try {
    await assertRpcNetwork(rpc, walletNetworks.mainnet, signal);
    const before = progress.before === null ? undefined : signature(progress.before);
    const rows = await rpc.getSignaturesForAddress(wallet, {
      commitment: "finalized", limit: pageSize, before, minContextSlot: first as Slot,
    }).send({ abortSignal: signal });
    if (rows.length > pageSize) throw new Error("invalid-history-page");
    const seen = new Set<string>(before ? [before] : []);
    let previousSlot: bigint | undefined;
    for (const row of rows) {
      const id = signature(row.signature);
      if (seen.has(id) || row.confirmationStatus !== "finalized" ||
          (previousSlot !== undefined && previousSlot < row.slot)) throw new Error("invalid-history-page");
      seen.add(id);
      previousSlot = row.slot;
      if (row.slot < first || row.slot > last) continue;
      const result = await rpc.getTransaction(id, {
        commitment: "finalized", encoding: "base64", maxSupportedTransactionVersion: 0,
      }).send({ abortSignal: signal });
      if (!result || result.slot !== row.slot || result.transaction[1] !== "base64") throw new Error("missing-history-transaction");
      if (result.version !== 0) continue;
      const encoded = result.transaction[0];
      const packet = decodeV0Transaction(encoded);
      if (!Buffer.from(packet.messageBytes).equals(original.messageBytes)) continue;
      const signerSlots = packet.slots.map(slot => base58.decode(slot));
      if (signerSlots[0] !== id || packet.slots.some(slot => !slot.some(Boolean))) throw new Error("unverified-history-packet");
      const wire = await inspectV0Transaction(encoded, { feePayer: original.signers[0], signers: original.signers,
        recentBlockhash: original.message.lifetimeToken, lookupTables: new Map(target.lookupTables) });
      const status = await rpc.getSignatureStatuses([id], { searchTransactionHistory: true }).send({ abortSignal: signal });
      const entry = status.value[0];
      if (status.value.length !== 1 || entry?.confirmationStatus !== "finalized" || entry.slot !== row.slot ||
          !result.meta || cpiCommitment(entry.err) !== cpiCommitment(result.meta.err)) throw new Error("unverified-finality");
      if (target.submittedSlots.some((slot, i) => slot !== null && slot !== signerSlots[i])) {
        return { ...progress, candidate, status: "conflict",
          conflict: { signature: id, slot: String(row.slot), reason: "changed-finalized-packet" } };
      }
      if (progress.reported?.status === "unrelated" && progress.reported.signature === id) {
        return { ...progress, candidate, status: "conflict",
          conflict: { signature: id, slot: String(row.slot), reason: "contradictory-reported-signature" } };
      }
      if (candidate && (candidate.signature !== id || candidate.slot !== String(row.slot))) {
        return { ...progress, candidate, status: "conflict", conflict: { signature: id, slot: String(row.slot),
          reason: candidate.signature !== id ? "multiple-history-candidates" : "changed-history-candidate-slot" } };
      }
      let economics: NonNullable<RecoveryProgress["candidate"]>["economics"] = "unverified";
      if (!target.managed && target.balanceEffectCommitment && result.meta.err === null) {
        const commitment = balanceEffectCommitment(readFinalizedBalanceEffects(result.meta, wire));
        if (commitment !== target.balanceEffectCommitment) {
          return { ...progress, candidate, status: "conflict", conflict: { signature: id, slot: String(row.slot), reason: "unexpected-finalized-effects" } };
        }
        economics = "matched-balances";
      }
      candidate = { signature: id, slot: String(row.slot), economics };
    }
    const tail = rows.at(-1);
    const scanned = rows.length < pageSize || (tail !== undefined && tail.slot < first);
    // “Scanned” ends this pass only. It cannot prove a transaction was absent.
    return { ...progress, before: tail?.signature ?? progress.before, candidate, pages: (progress.pages ?? 0) + 1,
      attempts: 0, retryAt: scanned && !candidate ? now + emptyScanDelayMs : 0, status: scanned ? "scanned" : "searching" };
  } catch {
    // Keep the cursor at the prior page on missing history, rate limits, or partial failure.
    const attempts = progress.attempts + 1;
    return { ...progress, candidate, attempts, retryAt: now + Math.min(60_000, 1000 * 2 ** attempts),
      status: attempts >= maxFailures ? "incident" : "searching" };
  }
}

/**
 * Native finalized metadata describes indexed balances and execution traces.
 * Historical binary account-state evidence must arrive through a separate source.
 */
export function readFinalizedBalanceEffects(meta: unknown, wire: ResolvedTransaction) {
  const row = object(meta);
  if (row.err === undefined ||
      !Array.isArray(row.innerInstructions) || row.innerInstructions.length > wire.instructions.length) {
    throw new Error("incomplete-finalized-effects");
  }
  const count = wire.accounts.length;
  const unsigned = (value: unknown) => u64(typeof value === "bigint" ? String(value) : String(integer(value, 0)));
  function lamports(list: unknown) {
    if (!Array.isArray(list) || list.length !== count) throw new Error("incomplete-finalized-effects");
    return list.map(unsigned);
  }
  const before = lamports(row.preBalances);
  const after = lamports(row.postBalances);
  function tokenBalances(list: unknown) {
    if (!Array.isArray(list) || list.length > count) throw new Error("incomplete-finalized-effects");
    const balances = new Map<number, { mint: string; owner: string; program: string; atoms: string; decimals: number }>();
    for (const value of list) {
      const token = object(value);
      const index = integer(typeof token.accountIndex === "bigint" ? Number(token.accountIndex) : token.accountIndex, 0, count - 1);
      const amount = object(token.uiTokenAmount);
      if (balances.has(index)) throw new Error("unexpected-finalized-token-account");
      balances.set(index, { mint: address(String(token.mint)), owner: address(String(token.owner)),
        program: address(String(token.programId)), atoms: String(u64(amount.amount)),
        decimals: integer(typeof amount.decimals === "bigint" ? Number(amount.decimals) : amount.decimals, 0, 255) });
    }
    return balances;
  }
  const tokensBefore = tokenBalances(row.preTokenBalances);
  const tokensAfter = tokenBalances(row.postTokenBalances);
  return {
    status: row.err === null ? "success" : "failure",
    feeLamports: String(unsigned(row.fee)),
    changes: wire.accounts.map(({ address }, i) => ({ address, lamports: String(after[i] - before[i]),
      tokenBefore: tokensBefore.get(i) ?? null, tokenAfter: tokensAfter.get(i) ?? null })),
    innerInstructions: row.innerInstructions, historicalAccountState: "unavailable", eligibleForSettlement: false,
  } as const;
}

/** Commits to same-bank deltas and identities. CPI and binary state require separate evidence. */
export function balanceEffectCommitment(effects: ReturnType<typeof readFinalizedBalanceEffects>) {
  const changes = effects.changes.map(({ address, lamports, tokenBefore, tokenAfter }) => {
    const identity = (token: typeof tokenBefore) => token ? [token.mint, token.owner, token.program, token.decimals] : null;
    return [address, lamports, identity(tokenBefore), identity(tokenAfter),
      String(u64(tokenAfter?.atoms ?? "0") - u64(tokenBefore?.atoms ?? "0"))];
  });
  return createHash("sha256").update(JSON.stringify([effects.status, effects.feeLamports, changes])).digest("hex");
}

/** The same parsed CPI fields must be present in simulation and finality. */
export function cpiCommitment(value: unknown) {
  function normalize(item: unknown): unknown {
    if (typeof item === "bigint" || typeof item === "number") return String(item);
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === "object") return Object.fromEntries(
      Object.entries(item).toSorted(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, normalize(value)]),
    );
    return item;
  }
  return createHash("sha256").update(JSON.stringify(normalize(value))).digest("hex");
}

type SettlementTarget = RecoveryTarget & {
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

export async function reconcileManagedOrder(rpc: Rpc, target: SettlementTarget, finalSignature: string) {
  const id = signature(finalSignature);
  const original = decodeV0Transaction(target.originalTransaction);
  validateRecoverySigners(target, original);
  const abortSignal = AbortSignal.timeout(8_000);
  await assertRpcNetwork(rpc, walletNetworks.mainnet, abortSignal);
  const [result, parsed, statuses] = await Promise.all([
    rpc.getTransaction(id, { commitment: "finalized", encoding: "base64", maxSupportedTransactionVersion: 0 }).send({ abortSignal }),
    rpc.getTransaction(id, { commitment: "finalized", encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }).send({ abortSignal }),
    rpc.getSignatureStatuses([id], { searchTransactionHistory: true }).send({ abortSignal }),
  ]);
  const status = statuses.value[0];
  if (!result || !parsed || result.transaction[1] !== "base64" || result.slot !== parsed.slot ||
      statuses.value.length !== 1 || !status ||
      status.confirmationStatus !== "finalized" || status.slot !== result.slot || !result.meta || !parsed.meta ||
      cpiCommitment(status.err) !== cpiCommitment(result.meta.err) ||
      cpiCommitment(status.err) !== cpiCommitment(parsed.meta.err)) throw new Error("unverified-finalized-execution");
  const slot = String(result.slot);
  if (result.version !== 0 || parsed.version !== 0) throw new Error("unverified-finalized-version");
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
      result.slot < u64(target.firstSlot) || result.slot > u64(target.lastSlot)) {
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
  const effects = readFinalizedBalanceEffects(result.meta, wire);
  const parsedEffects = readFinalizedBalanceEffects(parsed.meta, wire);
  if (wire.messageCommitment !== target.messageCommitment) throw new Error("changed-finalized-message");
  if (effects.status === "failure") {
    const feeOnly = (value: typeof effects) => value.feeLamports === target.feeLamports &&
      value.innerInstructions.length === 0 && value.changes.every((change, i) =>
        change.lamports === (i === 0 ? String(-u64(value.feeLamports)) : "0") &&
        JSON.stringify(change.tokenBefore) === JSON.stringify(change.tokenAfter));
    if (!feeOnly(effects) || !feeOnly(parsedEffects)) throw new FinalizedMismatch("unexpected-finalized-failure-effects", slot);
    return { kind: "finalized-failure", signature: id, slot,
      ...(target.managed || target.transfer ? { feeLamports: effects.feeLamports,
        userNetworkLamports: wire.feePayer === target.wallet ? effects.feeLamports : "0" } : {}) } as const;
  }
  if (target.managed) {
    try {
      const actual = managedBalanceEffects(effects, target.managed);
      const parsedActual = managedBalanceEffects(parsedEffects, target.managed);
      const credit = validateManagedTrace(parsedEffects.innerInstructions, target.managed.plan, target.managed.terms,
        u64(target.managed.rentLamports), target.managed.size);
      if (actual.commitment !== target.balanceEffectCommitment || parsedActual.commitment !== actual.commitment ||
          actual.outputCreditAtoms !== parsedActual.outputCreditAtoms || String(credit) !== actual.outputCreditAtoms) throw new Error("unexpected-managed-settlement");
      return { kind: "finalized-success", signature: id, slot, ...actual } as const;
    } catch {
      throw new FinalizedMismatch("unexpected-finalized-managed-effects", slot);
    }
  }
  if (balanceEffectCommitment(effects) !== target.balanceEffectCommitment ||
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
      accountSetupLamports: target.transfer.accountSetupLamports, userSetupLamports: target.transfer.userSetupLamports } as const;
  }
  return { kind: "finalized-success", signature: id, slot: String(result.slot) } as const;
}

/** Advance one bounded recovery step. The caller persists progress before settling. */
export async function advanceManagedRecovery(rpc: Rpc, target: SettlementTarget, history: RecoveryTarget,
  progress: RecoveryProgress, reportedSignature: string | null, knownSignature: string | null, now: number) {
  const pending = (next: RecoveryProgress) => ({ progress: next, finalized: null });
  const conflict = (signature: string, reason: string, slot?: string) =>
    pending({ ...progress, status: "conflict", conflict: { signature, reason, ...(slot === undefined ? {} : { slot }) } });
  if (progress.status === "conflict" || progress.status === "incident") return pending(progress);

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
      const attempts = (reported?.attempts ?? 0) + 1;
      reported = error instanceof FinalizedMismatch ? { signature: direct, status: "unrelated", slot: error.slot, reason: error.message } :
        { signature: direct, attempts, retryAt: now + Math.min(60_000, 1000 * 2 ** attempts), status: "unavailable" };
      progress = { ...progress, reported };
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
  if (candidate.signature === direct) return pending(progress);
  try {
    const finalized = await reconcileManagedOrder(rpc, { ...target, lastSlot: history.lastSlot }, candidate.signature);
    if (finalized.slot !== candidate.slot) return conflict(candidate.signature, "changed-history-candidate-slot", finalized.slot);
    return { progress, finalized };
  } catch (error) {
    if (error instanceof FinalizedMismatch) return conflict(candidate.signature, error.message, error.slot);
    return pending(progress);
  }
}
