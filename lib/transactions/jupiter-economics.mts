import { address } from "@solana/kit";
import { integer, u64 } from "./amounts.mts";
import { checkFinancialLimits, MAX_VALUATION_AGE_MS, type UsdUpperBound } from "./financial-limits.mts";
import type { TransactionIntent } from "./intent.mts";
import type { OrderRequest, OrderResult } from "./jupiter-adapter.mts";
import { OFFLINE_SWAP_FIXTURE_PROGRAM } from "./jupiter-contract.mts";
import { inspectV0Transaction, type WireExpectations } from "./wire.mts";

export const SOL_FEE_MINT = "So11111111111111111111111111111111111111112";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MAX_FIXTURE_AGE_MS = 60_000;

interface InstructionEvidence {
  readonly program: string;
  readonly accounts: readonly string[];
  readonly dataHex: string;
}

interface AccountState {
  readonly address: string;
  readonly lamports: string;
  readonly programOwner: string;
  /** Commitment to non-balance data, including authorities, delegates, flags and executable state. */
  readonly nonBalanceDataHash: string;
  readonly token?: { readonly mint: string; readonly authority: string; readonly atoms: string };
}

interface TokenTransfer {
  readonly from: string;
  readonly to: string;
  readonly mint: string;
  readonly atoms: string;
}

export interface FixtureEconomics {
  readonly wire: WireExpectations;
  readonly lifetime: {
    readonly network: "mainnet";
    readonly blockHeight: string;
    readonly lastValidBlockHeight: string;
    readonly expiresAt: number;
    readonly observedAt: number;
  };
  /** Independently reviewed fixture plan, including exact resolved addresses and privileges. */
  readonly plan: {
    readonly router: "metis" | "jupiterz" | "dflow" | "okx";
    readonly messageCommitment: string;
    readonly accounts: readonly { readonly address: string; readonly signer: boolean; readonly writable: boolean }[];
    readonly topLevel: readonly InstructionEvidence[];
    readonly inner: readonly { readonly parent: number; readonly instruction: InstructionEvidence }[];
    readonly inputAccount: string;
    readonly outputAccount: string;
    readonly transfers: readonly TokenTransfer[];
    readonly platformFee: TokenTransfer | null;
    readonly feeBps: number;
    readonly benchmarkOutputAtoms: string;
    readonly enforcedMinimumOutputAtoms: string;
    readonly maximumOutputAtoms: string;
    readonly maxFeeLamports: string;
  };
  readonly mints: ReadonlyMap<string, { readonly address: string; readonly programOwner: string; readonly initialized: boolean }>;
  readonly simulation: {
    readonly network: "mainnet";
    readonly messageCommitment: string;
    readonly observedAt: number;
    readonly succeeded: boolean;
    readonly before: readonly AccountState[];
    readonly after: readonly AccountState[];
    readonly inner: FixtureEconomics["plan"]["inner"];
    readonly signatureFeeLamports: string;
    readonly priorityFeeLamports: string;
  };
  readonly valuations: ReadonlyMap<string, UsdUpperBound>;
  readonly dailyUsage: { readonly userId: string; readonly utcDay: string; readonly microdollars: string };
}

function fresh(observedAt: number, now: number) {
  if (integer(observedAt, 0, now) < now - MAX_FIXTURE_AGE_MS) throw new Error("stale-evidence");
}

function toHex(data: ArrayLike<number>) {
  return Array.from(data, byte => byte.toString(16).padStart(2, "0")).join("");
}

function sameInstruction(actual: InstructionEvidence, expected: InstructionEvidence) {
  return actual.program === expected.program && actual.dataHex === expected.dataHex &&
    actual.accounts.length === expected.accounts.length &&
    actual.accounts.every((account, i) => account === expected.accounts[i]);
}

function checkAccounts(
  accounts: FixtureEconomics["plan"]["accounts"], evidence: FixtureEconomics,
  wallet: string, order: Extract<OrderResult, { kind: "transaction" }>["order"], networkFees: bigint,
) {
  const { before, after } = evidence.simulation;
  const { plan, mints } = evidence;
  if (before.length !== accounts.length || after.length !== accounts.length) throw new Error("incomplete-account-evidence");
  const knownAccounts = new Map(accounts.map((account, i) => [account.address, { ...account, before: before[i] }]));
  for (const mint of [order.inputMint, order.outputMint]) {
    const verified = mints.get(mint);
    if (mint === SOL_FEE_MINT || verified?.address !== mint || verified.programOwner !== TOKEN_PROGRAM ||
        verified.initialized !== true) throw new Error("unverified-mint");
  }
  const input = knownAccounts.get(plan.inputAccount);
  const output = knownAccounts.get(plan.outputAccount);
  if (input?.before.token?.mint !== order.inputMint || input?.before.token?.authority !== wallet ||
      output?.before.token?.mint !== order.outputMint || output?.before.token?.authority !== wallet) {
    throw new Error("invalid-wallet-token-account");
  }
  const tokenDeltas = new Map<string, bigint>();
  const transfers = plan.platformFee ? [...plan.transfers, plan.platformFee] : plan.transfers;
  if (evidence.simulation.inner.length !== transfers.length) throw new Error("unsupported-cpi-effect");
  for (const [index, transfer] of transfers.entries()) {
    const from = knownAccounts.get(transfer.from);
    const to = knownAccounts.get(transfer.to);
    if (transfer.from === transfer.to || !from?.writable || !to?.writable ||
        from.before.token?.mint !== transfer.mint || to.before.token?.mint !== transfer.mint ||
        ![order.inputMint, order.outputMint].includes(transfer.mint)) throw new Error("unexpected-transfer");
    const atoms = u64(transfer.atoms);
    if (!atoms) throw new Error("empty-transfer");
    // The fixture schema permits only classic SPL Transfer CPIs with the exact
    // source, destination, authority and u64 amount. Other CPI shapes fail closed.
    const data = new Uint8Array(9);
    data[0] = 3;
    new DataView(data.buffer).setBigUint64(1, atoms, true);
    const expectedCpi = { program: TOKEN_PROGRAM, accounts: [transfer.from, transfer.to, from.before.token.authority],
      dataHex: toHex(data) };
    if (!sameInstruction(evidence.simulation.inner[index].instruction, expectedCpi)) throw new Error("unsupported-cpi-effect");
    tokenDeltas.set(transfer.from, (tokenDeltas.get(transfer.from) ?? BigInt(0)) - atoms);
    tokenDeltas.set(transfer.to, (tokenDeltas.get(transfer.to) ?? BigInt(0)) + atoms);
  }
  const allowedDebit = plan.platformFee?.mint === order.inputMint ? plan.inputAccount : plan.outputAccount;
  if (plan.platformFee && (plan.platformFee.from !== allowedDebit ||
      knownAccounts.get(plan.platformFee.to)?.before.token?.authority === wallet)) throw new Error("unexpected-platform-fee");

  let received = BigInt(0);
  for (const [i, account] of accounts.entries()) {
    const pre = before[i];
    const post = after[i];
    if (pre.address !== account.address || post.address !== account.address ||
        pre.programOwner !== post.programOwner || pre.nonBalanceDataHash !== post.nonBalanceDataHash ||
        !/^[a-f0-9]{64}$/u.test(pre.nonBalanceDataHash) || (account.address === wallet && pre.programOwner !== SYSTEM_PROGRAM)) {
      throw new Error("unexpected-account-change");
    }
    const lamportDelta = u64(post.lamports) - u64(pre.lamports);
    if (lamportDelta !== (account.address === wallet ? -networkFees : BigInt(0))) throw new Error("unexpected-sol-debit");
    if (!!pre.token !== !!post.token || (pre.programOwner === TOKEN_PROGRAM && !pre.token)) {
      throw new Error("unsupported-token-account");
    }
    if (!pre.token || !post.token) continue;
    if (pre.programOwner !== TOKEN_PROGRAM || pre.token.mint !== post.token.mint ||
        pre.token.authority !== post.token.authority) throw new Error("unexpected-token-authority");
    address(pre.token.authority);
    address(pre.token.mint);
    const delta = u64(post.token.atoms) - u64(pre.token.atoms);
    if (delta !== (tokenDeltas.get(account.address) ?? BigInt(0))) throw new Error("unexpected-token-movement");
    if (account.address === plan.inputAccount) {
      if (delta !== -u64(order.inputAtoms)) throw new Error("wrong-input-amount");
    } else if (account.address === plan.outputAccount) {
      received = delta;
    } else if (pre.token.authority === wallet && delta !== BigInt(0)) {
      throw new Error("unexpected-wallet-token-movement");
    }
  }
  if (received < u64(order.minimumOutputAtoms) || received > u64(plan.maximumOutputAtoms)) {
    throw new Error("output-outside-approved-range");
  }
}

/** Offline evidence only. An exact fixture trace does not establish any real router schema. */
export async function prepareOfflineJupiterIntent(input: {
  readonly id: string;
  readonly userId: string;
  readonly wallet: string;
  readonly network: "mainnet";
  readonly request: OrderRequest;
  readonly result: Extract<OrderResult, { kind: "transaction" }>;
  readonly evidence: FixtureEconomics;
  readonly now: number;
}): Promise<{ readonly intent: TransactionIntent; readonly exposureMicrodollars: string; readonly maximumOutputAtoms: string; readonly eligibleForExecution: false }> {
  const { evidence, result, wallet, userId, id, now, request } = input;
  const { order } = result;
  const { plan, simulation, lifetime } = evidence;
  integer(now, 0);
  if (!id || !userId || wallet !== order.taker || request.taker !== wallet ||
      request.inputMint !== order.inputMint || request.outputMint !== order.outputMint ||
      u64(request.inputAtoms) !== u64(order.inputAtoms)) throw new Error("unexpected-intent-identity");
  if (input.network !== "mainnet" || lifetime.network !== input.network || simulation.network !== input.network) {
    throw new Error("network-mismatch");
  }
  fresh(lifetime.observedAt, now);
  fresh(simulation.observedAt, now);
  const expiresAt = Math.min(integer(lifetime.expiresAt, 0), order.expiresAt ?? Infinity,
    lifetime.observedAt + MAX_FIXTURE_AGE_MS, simulation.observedAt + MAX_FIXTURE_AGE_MS);
  if (expiresAt <= now || u64(lifetime.blockHeight) > u64(lifetime.lastValidBlockHeight) ||
      (order.lastValidBlockHeight !== null && u64(order.lastValidBlockHeight) !== u64(lifetime.lastValidBlockHeight))) {
    throw new Error("unverified-order-lifetime");
  }
  const inspection = await inspectV0Transaction(order.transaction, evidence.wire);
  if (inspection.messageCommitment !== result.inspection.messageCommitment ||
      inspection.messageCommitment !== plan.messageCommitment || inspection.messageCommitment !== simulation.messageCommitment) {
    throw new Error("evidence-message-mismatch");
  }
  if (order.fees.sponsored || inspection.feePayer !== wallet) throw new Error("unexpected-sponsorship");
  if (inspection.signers.length !== 1 || inspection.signers[0] !== wallet) throw new Error("unapproved-additional-signer");
  if (order.router !== plan.router || !plan.topLevel.length || simulation.succeeded !== true ||
      plan.accounts.length !== inspection.accounts.length ||
      !inspection.accounts.every((account, i) => account.address === plan.accounts[i].address &&
        account.writable === plan.accounts[i].writable && account.signer === plan.accounts[i].signer)) {
    throw new Error("unverified-router-or-accounts");
  }
  const topLevel = inspection.instructions.map(instruction => ({
    program: instruction.program, accounts: instruction.accounts.map(account => account.address),
    dataHex: toHex(instruction.data ?? []),
  }));
  if (topLevel.length !== plan.topLevel.length ||
      !topLevel.every(instruction => instruction.program === OFFLINE_SWAP_FIXTURE_PROGRAM) ||
      !topLevel.every((instruction, i) => sameInstruction(instruction, plan.topLevel[i])) ||
      simulation.inner.length !== plan.inner.length ||
      !simulation.inner.every(({ parent, instruction }, i) => Number.isInteger(parent) && parent >= 0 &&
        parent < topLevel.length && parent === plan.inner[i].parent &&
        plan.accounts.some(account => account.address === instruction.program) &&
        instruction.accounts.every(key => plan.accounts.some(account => account.address === key)) &&
        sameInstruction(instruction, plan.inner[i].instruction))) throw new Error("unexpected-instruction-effect");

  const signatureFee = u64(simulation.signatureFeeLamports);
  const priorityFee = u64(simulation.priorityFeeLamports);
  const networkFees = signatureFee + priorityFee;
  const platformAtoms = u64(plan.platformFee?.atoms ?? "0");
  if (signatureFee !== u64(order.fees.signatureLamports) || priorityFee !== u64(order.fees.priorityLamports) ||
      networkFees > u64(plan.maxFeeLamports) || u64(order.fees.rentLamports) !== BigInt(0) ||
      platformAtoms !== u64(order.fees.platformAtoms) ||
      (plan.platformFee && plan.platformFee.mint !== order.fees.mint) ||
      order.fees.bps !== integer(plan.feeBps, 0, 10_000)) throw new Error("unexpected-fees");

  const benchmark = u64(plan.benchmarkOutputAtoms);
  const quote = u64(order.outputAtoms);
  const maxImpact = integer(request.maxPriceImpactBps, 0, 10_000);
  const impact = benchmark > quote ? benchmark - quote : quote - benchmark;
  if (!benchmark || impact * BigInt(10_000) > benchmark * BigInt(maxImpact) || order.priceImpactBps > maxImpact ||
      order.slippageBps > integer(request.maxSlippageBps, 0, 10_000) ||
      u64(plan.enforcedMinimumOutputAtoms) !== u64(order.minimumOutputAtoms) ||
      u64(plan.maximumOutputAtoms) < quote) throw new Error("unverified-trade-bounds");

  checkAccounts(inspection.accounts, evidence, wallet, order, networkFees);
  const fees = [{ mint: SOL_FEE_MINT, maximumAtoms: String(networkFees) }];
  if (platformAtoms) fees.push({ mint: order.fees.mint, maximumAtoms: String(platformAtoms) });
  if (evidence.dailyUsage.userId !== userId) throw new Error("daily-usage-owner-mismatch");
  const exposureMicrodollars = checkFinancialLimits({
    input: { mint: order.inputMint, atoms: order.inputAtoms },
    outputUpperBound: { mint: order.outputMint, atoms: plan.maximumOutputAtoms },
    fees: fees.map(fee => ({ mint: fee.mint, atoms: fee.maximumAtoms })),
    independentlyVerified: evidence.valuations, dailyUsage: evidence.dailyUsage, now,
  });
  // Revalidate before crossing a price freshness boundary or a new UTC day.
  const valuedMints = [order.inputMint, order.outputMint, ...fees.filter(fee => fee.maximumAtoms !== "0").map(fee => fee.mint)];
  const nextUtcDay = (Math.floor(now / 86_400_000) + 1) * 86_400_000;
  const validUntil = valuedMints.reduce((deadline, mint) => {
    const valuation = evidence.valuations.get(mint);
    if (!valuation) throw new Error("valuation-unavailable");
    return Math.min(deadline, valuation.expiresAt, valuation.observedAt + MAX_VALUATION_AGE_MS);
  }, Math.min(expiresAt, nextUtcDay));
  if (validUntil <= now) throw new Error("valuation-unavailable");
  const intent: TransactionIntent = {
    id, userId, wallet, network: input.network, operation: "swap", inputMint: order.inputMint,
    outputMint: order.outputMint, inputAtoms: order.inputAtoms, quotedOutputAtoms: order.outputAtoms,
    minimumOutputAtoms: order.minimumOutputAtoms, slippageBps: order.slippageBps, maxPriceImpactBps: maxImpact,
    fees, providerRequestId: order.requestId, messageCommitment: inspection.messageCommitment,
    blockhash: inspection.recentBlockhash, lastValidBlockHeight: lifetime.lastValidBlockHeight,
    expiresAt: validUntil, status: "prepared", createdAt: now, updatedAt: now,
  };
  return { intent, exposureMicrodollars, maximumOutputAtoms: plan.maximumOutputAtoms, eligibleForExecution: false };
}
