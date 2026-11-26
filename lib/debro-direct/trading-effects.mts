import { SPL_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_DECIMALS } from "@debro-direct/sdk";
import { base58Decode } from "./address.mts";
import type { AccountCreation, TradeEffects } from "./trading-plan.mts";
import type { TradeReview } from "./trading-intent.mts";

export type FundedCreation = AccountCreation & { rent: string };
export type EffectPlan = Omit<TradeEffects, "created"> & { created: FundedCreation[] };
type TokenBalance = {
  accountIndex: number; mint: string; owner?: string; programId?: string;
  uiTokenAmount: { amount: string; decimals: number };
};
type InnerInstruction = { programIdIndex: number; accounts: readonly number[]; data: string };
type BalanceEffects = {
  fee: bigint | null;
  preBalances: readonly bigint[] | null;
  postBalances: readonly bigint[] | null;
  preTokenBalances?: readonly TokenBalance[] | null;
  postTokenBalances?: readonly TokenBalance[] | null;
};

/** Uses this transaction's balance records, including the actual vault balance at execution. */
export function checkBalanceEffects(
  keys: readonly string[], review: TradeReview, plan: EffectPlan, meta: BalanceEffects,
) {
  const { fee, preBalances: pre, postBalances: post, preTokenBalances, postTokenBalances } = meta;
  if (keys[0] !== review.wallet || fee !== BigInt(review.fee) ||
    pre?.length !== keys.length || post?.length !== keys.length || !preTokenBalances || !postTokenBalances) return null;
  const index = (key: string) => keys.indexOf(key);
  const tokenMap = (balances: readonly TokenBalance[]) => {
    const map = new Map<number, TokenBalance>();
    for (const row of balances) {
      if (!Number.isInteger(row.accountIndex) || !keys[row.accountIndex] || map.has(row.accountIndex) ||
        !/^(0|[1-9]\d{0,19})$/u.test(row.uiTokenAmount.amount)) throw new Error("invalid-token-metadata");
      map.set(row.accountIndex, row);
    }
    return map;
  };
  const before = tokenMap(preTokenBalances);
  const after = tokenMap(postTokenBalances);
  const amount = (row?: TokenBalance) => BigInt(row?.uiTokenAmount.amount ?? "0");
  const matches = (row: TokenBalance | undefined, mint: string, owner: string) =>
    row?.mint === mint && row.owner === owner && row.programId === SPL_TOKEN_PROGRAM_ID &&
    row.uiTokenAmount.decimals === TOKEN_DECIMALS;

  const lamports = Array<bigint>(keys.length).fill(BigInt(0));
  lamports[0] = -fee;
  for (const account of plan.created) {
    const i = index(account.address);
    if (i < 0 || post[i] === BigInt(0)) return null;
    const increase = post[i] - pre[i];
    // An idempotent ATA may already exist by execution time.
    if (increase === BigInt(0)) {
      if (review.intent.operation !== "setup" || !account.mint || !account.owner ||
        !matches(before.get(i), account.mint, account.owner)) return null;
    } else if (increase < BigInt(0) || post[i] !== BigInt(account.rent)) return null;
    if (account.mint && (!account.owner || !matches(after.get(i), account.mint, account.owner))) return null;
    lamports[i] += increase;
    lamports[0] -= increase;
  }

  const transfers = [...plan.transfers];
  let closesOrder = false;
  let refundAtoms: string | undefined;
  if (plan.vault && review.order) {
    const orderIndex = index(review.order);
    const vaultIndex = index(plan.vault);
    const makerIndex = index(review.maker);
    if (orderIndex < 0 || vaultIndex < 0 || makerIndex < 0 || pre[orderIndex] === BigInt(0) || pre[vaultIndex] === BigInt(0)) return null;
    closesOrder = post[orderIndex] === BigInt(0) && post[vaultIndex] === BigInt(0);
    if (closesOrder) {
      if (!plan.allEscrowRefund || after.has(vaultIndex)) return null;
      const paid = transfers.filter(transfer => transfer.from === plan.vault)
        .reduce((sum, transfer) => sum + BigInt(transfer.atoms), BigInt(0));
      const refund = amount(before.get(vaultIndex)) - paid;
      if (refund < BigInt(0) || review.intent.operation === "cancel" && refund === BigInt(0)) return null;
      if (refund) transfers.push({ ...plan.allEscrowRefund, atoms: String(refund) });
      refundAtoms = String(refund);
      lamports[orderIndex] -= pre[orderIndex];
      lamports[vaultIndex] -= pre[vaultIndex];
      lamports[makerIndex] += pre[orderIndex] + pre[vaultIndex];
    } else if (review.intent.operation === "cancel" || post[orderIndex] === BigInt(0) || post[vaultIndex] === BigInt(0)) {
      return null;
    }
  }

  const deltas = Array<bigint>(keys.length).fill(BigInt(0));
  for (const transfer of transfers) {
    const from = index(transfer.from);
    const to = index(transfer.to);
    if (from < 0 || to < 0 || !matches(before.get(from), transfer.mint, transfer.authority) ||
      !matches(after.get(to), transfer.mint, transfer.recipient) ||
      (after.has(from) && !matches(after.get(from), transfer.mint, transfer.authority)) ||
      (before.has(to) && !matches(before.get(to), transfer.mint, transfer.recipient))) return null;
    deltas[from] -= BigInt(transfer.atoms);
    deltas[to] += BigInt(transfer.atoms);
  }
  if (keys.some((_, i) => post[i] - pre[i] !== lamports[i] ||
    amount(after.get(i)) - amount(before.get(i)) !== deltas[i])) return null;
  return { transfers, closesOrder, refundAtoms };
}

/** Verify checked transfers, escrow closure, and invoked programs in the finalized record. */
export function checkInnerEffects(
  keys: readonly string[], review: TradeReview, plan: EffectPlan,
  result: NonNullable<ReturnType<typeof checkBalanceEffects>>,
  inner: readonly { index: number; instructions: readonly InnerInstruction[] }[] | null,
): boolean {
  if (!inner) return false;
  const expected = [...result.transfers];
  let closed = false;
  for (const group of inner) {
    for (const ix of group.instructions) {
      const program = keys[ix.programIdIndex];
      const data = base58Decode(ix.data);
      if (!data?.length || ix.accounts.some(index => !keys[index])) return false;
      if (program === SYSTEM_PROGRAM_ID) {
        // The app only permits System CPI while allocating one of the reviewed accounts.
        if (!plan.created.length || !ix.accounts.some(index => plan.created.some(account => account.address === keys[index]))) return false;
        continue;
      }
      if (program !== SPL_TOKEN_PROGRAM_ID) return false;
      const accounts = ix.accounts.map(index => keys[index]);
      if (data[0] === 12 && data.length === 10 && data[9] === TOKEN_DECIMALS) {
        const transfer = expected.shift();
        const atoms = new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(1, true);
        if (!transfer || String(atoms) !== transfer.atoms || accounts.length !== 4 ||
          [transfer.from, transfer.mint, transfer.to, transfer.authority].some((key, index) => key !== accounts[index])) return false;
      } else if (data[0] === 9 && data.length === 1) {
        if (closed || !result.closesOrder || accounts.length !== 3 ||
          accounts[0] !== plan.vault || accounts[1] !== review.maker || accounts[2] !== review.order) return false;
        closed = true;
      } else {
        // SPL InitializeAccount3, GetAccountDataSize, and InitializeImmutableOwner.
        if (![18, 21, 22].includes(data[0]) || !plan.created.some(account =>
          account.mint && (accounts[0] === account.address || data[0] === 21 && accounts[0] === account.mint))) return false;
      }
    }
  }
  return !expected.length && closed === result.closesOrder;
}
