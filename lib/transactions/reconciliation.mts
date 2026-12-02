import { createHash } from "node:crypto";
import { getBase58Decoder } from "@solana/kit";
import { integer, u64 } from "./amounts.mts";
import { SOL_FEE_MINT, type FixtureEconomics } from "./jupiter-economics.mts";
import type { TransactionIntent } from "./intent.mts";
import { decodeTransactionBase64, inspectV0Transaction, type WireExpectations } from "./wire.mts";

type Simulation = FixtureEconomics["simulation"];
type AccountState = Simulation["before"][number];
type Effects = Pick<Simulation, "before" | "after" | "signatureFeeLamports" | "priorityFeeLamports" | "inner">;

export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function identity(account: AccountState) {
  if (!/^[a-f0-9]{64}$/u.test(account.nonBalanceDataHash)) throw new Error("invalid-account-evidence");
  return [account.address, account.programOwner, account.nonBalanceDataHash,
    account.token?.mint ?? null, account.token?.authority ?? null];
}

function changes(effects: Effects) {
  if (effects.before.length !== effects.after.length) throw new Error("incomplete-finalized-accounts");
  return effects.before.map((before, i) => {
    const after = effects.after[i];
    const key = identity(before);
    if (JSON.stringify(key) !== JSON.stringify(identity(after))) throw new Error("changed-finalized-account");
    return {
      key,
      sol: String(u64(after.lamports) - u64(before.lamports)),
      token: String(u64(after.token?.atoms ?? "0") - u64(before.token?.atoms ?? "0")),
    };
  });
}

export function accountCommitment(accounts: readonly AccountState[]): string {
  return digest(accounts.map(identity));
}

export function effectCommitment(effects: Effects): string {
  return digest([changes(effects), String(u64(effects.signatureFeeLamports)), String(u64(effects.priorityFeeLamports)),
    effects.inner.map(({ parent, instruction }) => [parent, instruction.program, instruction.accounts, instruction.dataHex])]);
}

export type ReconciliationEvidence =
  | { readonly kind: "unavailable" | "missing" | "ambiguous" }
  | { readonly kind: "transaction"; readonly network: "mainnet"; readonly finality: "confirmed" | "finalized";
      readonly signature: string; readonly slot: string; readonly signedTransaction: string; readonly wire: WireExpectations;
      readonly outcome: { readonly kind: "success" | "failure"; readonly effects: Effects };
      readonly blockTimeMs: number }
  | { readonly kind: "proven-absent"; readonly network: "mainnet"; readonly signature: string;
      readonly messageCommitment: string; readonly blockhash: string;
      /** Trusted fixture assertion that the entire relevant finalized landing window was searched. */
      readonly completeFinalizedHistory: true; readonly finalizedBlockHeight: string };

export interface ReconciliationTarget {
  readonly intent: TransactionIntent;
  readonly signature: string;
  readonly submissionAtMs: number;
  readonly effectCommitment: string;
  readonly accountCommitment: string;
}

export type ReconciliationSource = (target: Readonly<{
  network: "mainnet"; signature: string; messageCommitment: string; blockhash: string; lastValidBlockHeight: string | null;
}>) => Promise<ReconciliationEvidence>;

export type NormalizedReconciliation =
  | { readonly kind: "unavailable" | "missing" | "ambiguous" | "unclaimed-expiry"; readonly observedAt: number }
  | { readonly kind: "proven-absent"; readonly observedAt: number; readonly finalizedBlockHeight: string }
  | { readonly kind: "confirmed"; readonly signature: string; readonly slot: string; readonly observedAt: number }
  | { readonly kind: "finalized-success" | "finalized-failure"; readonly signature: string; readonly slot: string;
      readonly observedAt: number; readonly blockTimeMs: number; readonly effectCommitment: string };

export async function verifyReconciliation(target: ReconciliationTarget, evidence: ReconciliationEvidence,
  now: number): Promise<NormalizedReconciliation> {
  const { intent, signature } = target;
  if (evidence.kind === "unavailable" || evidence.kind === "missing" || evidence.kind === "ambiguous") {
    return { kind: evidence.kind, observedAt: now };
  }
  if (!("network" in evidence) || evidence.network !== intent.network || evidence.signature !== signature) {
    throw new Error("reconciliation-identity-mismatch");
  }
  if (evidence.kind === "proven-absent") {
    if (evidence.completeFinalizedHistory !== true || evidence.messageCommitment !== intent.messageCommitment ||
        evidence.blockhash !== intent.blockhash || now < intent.expiresAt || intent.lastValidBlockHeight === null ||
        u64(evidence.finalizedBlockHeight) <= u64(intent.lastValidBlockHeight)) throw new Error("incomplete-absence-proof");
    return { kind: "proven-absent", finalizedBlockHeight: evidence.finalizedBlockHeight, observedAt: now };
  }
  const wire = await inspectV0Transaction(evidence.signedTransaction, evidence.wire);
  const packet = decodeTransactionBase64(evidence.signedTransaction);
  if (wire.signers.length !== 1 || wire.feePayer !== intent.wallet || !wire.occupiedSignatureSlots[0] ||
      wire.recentBlockhash !== intent.blockhash || wire.messageCommitment !== intent.messageCommitment ||
      getBase58Decoder().decode(packet.subarray(1, 65)) !== signature) throw new Error("reconciliation-message-mismatch");

  if (evidence.finality !== "confirmed" && evidence.finality !== "finalized") throw new Error("invalid-finality");
  const slot = String(u64(evidence.slot));
  if (evidence.finality === "confirmed") return { kind: "confirmed", slot, signature, observedAt: now };

  const blockTimeMs = integer(evidence.blockTimeMs, 0, now);
  // Solana block time has second precision and is an estimate.
  if (blockTimeMs < target.submissionAtMs - 60_000) throw new Error("unexpected-settlement-time");
  const { outcome } = evidence;
  if (accountCommitment(outcome.effects.before) !== target.accountCommitment) throw new Error("reconciliation-account-mismatch");
  const commitment = effectCommitment(outcome.effects);
  if (outcome.kind === "success") {
    // The fixture permits only the exact previously reviewed economic effects,
    // including the account identities, inner transfers and all fees.
    if (commitment !== target.effectCommitment) throw new Error("reconciliation-effects-mismatch");
  } else if (outcome.kind === "failure") {
    const fee = u64(outcome.effects.signatureFeeLamports) + u64(outcome.effects.priorityFeeLamports);
    const cap = intent.fees.find(bound => bound.mint === SOL_FEE_MINT);
    const delta = changes(outcome.effects);
    if (!cap || fee > u64(cap.maximumAtoms) || wire.accounts.length !== delta.length ||
        !delta.every(({ key, sol, token }, i) =>
          key[0] === wire.accounts[i].address && token === "0" && BigInt(sol) === (i === 0 ? -fee : BigInt(0)))) {
      throw new Error("reconciliation-failed-effects-mismatch");
    }
  } else {
    throw new Error("unsupported-settlement-outcome");
  }
  return { kind: outcome.kind === "success" ? "finalized-success" : "finalized-failure",
    observedAt: now, signature, slot, blockTimeMs, effectCommitment: commitment };
}
