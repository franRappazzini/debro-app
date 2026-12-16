import { createHash } from "node:crypto";
import { address } from "@solana/kit";
import { object } from "../xstocks/catalog.mts";
import { integer, u64 } from "./amounts.mts";
import type { ResolvedTransaction } from "./wire.mts";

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
      lamportsBefore: String(before[i]), lamportsAfter: String(after[i]),
      tokenBefore: tokensBefore.get(i) ?? null, tokenAfter: tokensAfter.get(i) ?? null })),
    innerInstructions: row.innerInstructions, historicalAccountState: "unavailable", eligibleForSettlement: false,
  } as const;
}

/** Optional display evidence. Never affects the decision to settle a trade. */
export function finalizedWalletEffects(
  base: ReturnType<typeof readFinalizedBalanceEffects>, parsed: ReturnType<typeof readFinalizedBalanceEffects>, wallet: string,
) {
  // Both independently decoded responses must agree on absolute balances, not
  // merely their deltas. A mismatch only disables the display shortcut.
  if (base.status !== "success" || parsed.status !== "success" ||
      JSON.stringify(base.changes) !== JSON.stringify(parsed.changes)) return undefined;
  const native = base.changes.find(change => change.address === wallet);
  if (!native) return undefined;
  const tokens = [];
  for (const change of base.changes) {
    const before = change.tokenBefore, after = change.tokenAfter;
    if (before?.owner !== wallet && after?.owner !== wallet) continue;
    // Ownership or mint changes cannot safely be applied as a balance delta.
    if (before && after && (before.owner !== after.owner || before.mint !== after.mint ||
        before.program !== after.program || before.decimals !== after.decimals)) return undefined;
    if (JSON.stringify(before) !== JSON.stringify(after)) tokens.push({ address: change.address, before, after });
  }
  return { wallet, sol: { before: native.lamportsBefore, after: native.lamportsAfter }, tokens };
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
