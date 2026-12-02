import { createHash } from "node:crypto";
import { address, getBase58Decoder, signature, type Slot, type createSolanaRpc } from "@solana/kit";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { object } from "../xstocks/catalog.mts";
import { integer, u64 } from "./amounts.mts";
import { decodeV0Transaction, inspectV0Transaction, type ResolvedTransaction } from "./wire.mts";

type Rpc = Pick<ReturnType<typeof createSolanaRpc>, "getGenesisHash" | "getSignaturesForAddress" | "getTransaction" | "getSignatureStatuses">;
export type RecoveryTarget = {
  wallet: string; originalTransaction: string; submittedSlots: readonly (string | null)[];
  firstSlot: string; lastSlot: string;
  balanceEffectCommitment?: string;
};
export type RecoveryProgress = {
  before: string | null;
  candidate: { signature: string; slot: string; economics: "matched-balances" | "unverified" } | null;
  pages?: number;
  attempts: number;
  retryAt: number;
  status: "searching" | "scanned" | "conflict" | "incident";
};
export const initialRecoveryProgress: RecoveryProgress = {
  before: null, candidate: null, attempts: 0, retryAt: 0, status: "searching",
};

const pageSize = 8;
const maxFailures = 6;
const base58 = getBase58Decoder();

/** One bounded finalized history page. Persist the result with compare-and-swap before another page. */
export async function discoverManagedOrder(rpc: Rpc, target: RecoveryTarget, progress: RecoveryProgress, now: number): Promise<RecoveryProgress> {
  integer(now, 0);
  if (progress.status !== "searching" || now < progress.retryAt) return progress;
  if ((progress.pages ?? 0) >= 64) return { ...progress, status: "incident" };
  const first = u64(target.firstSlot);
  const last = u64(target.lastSlot);
  const original = decodeV0Transaction(target.originalTransaction);
  const wallet = address(target.wallet);
  // Initial supported managed profile: three ordered signers, no lookup tables.
  if (first > last || original.signers.length !== 3 || original.signers[2] !== wallet ||
      original.message.addressTableLookups?.length || target.submittedSlots.length !== 3 || !target.submittedSlots[2]) {
    throw new Error("unsupported-recovery-target");
  }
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
      if (signerSlots[0] !== id || packet.slots.some(slot => !slot.some(Boolean)) ||
          target.submittedSlots.some((slot, i) => slot !== null && slot !== signerSlots[i])) {
        return { ...progress, candidate, status: "conflict" };
      }
      const wire = await inspectV0Transaction(encoded, { feePayer: original.signers[0], signers: original.signers,
        recentBlockhash: original.message.lifetimeToken });
      const status = await rpc.getSignatureStatuses([id], { searchTransactionHistory: true }).send({ abortSignal: signal });
      const entry = status.value[0];
      if (status.value.length !== 1 || entry?.confirmationStatus !== "finalized" || entry.slot !== row.slot ||
          !result.meta || JSON.stringify(entry.err) !== JSON.stringify(result.meta.err)) throw new Error("unverified-finality");
      if (candidate && candidate.signature !== id) return { ...progress, candidate, status: "conflict" };
      let economics: NonNullable<RecoveryProgress["candidate"]>["economics"] = "unverified";
      if (target.balanceEffectCommitment && result.meta.err === null) {
        const commitment = balanceEffectCommitment(readFinalizedBalanceEffects(result.meta, wire));
        if (commitment !== target.balanceEffectCommitment) return { ...progress, candidate, status: "conflict" };
        economics = "matched-balances";
      }
      candidate = { signature: id, slot: String(row.slot), economics };
    }
    const tail = rows.at(-1);
    const scanned = rows.length < pageSize || (tail !== undefined && tail.slot < first);
    // “Scanned” ends this pass only. It cannot prove a transaction was absent.
    return { before: tail?.signature ?? progress.before, candidate, pages: (progress.pages ?? 0) + 1, attempts: 0, retryAt: 0,
      status: scanned ? "scanned" : "searching" };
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
  if (wire.lookupTableAddresses.length || row.err === undefined ||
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
      if (balances.has(index) || !wire.accounts[index].writable) throw new Error("unexpected-finalized-token-account");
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
