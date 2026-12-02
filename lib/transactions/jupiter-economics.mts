import { findAssociatedTokenPda } from "@solana-program/token";
import { walletNetworks } from "../portfolio/networks.mts";
import { tokenPrograms } from "../xstocks/catalog.mts";
import { investmentUiToRawAtoms, mintQuantityRatio, type MintAmountEvidence } from "../xstocks/mint-amounts.mts";
import { address, getAddressEncoder } from "@solana/kit";
import { verifyInvestmentTokenSnapshot } from "./jupiter-simulation.mts";
import { integer, u64 } from "./amounts.mts";
import { checkFinancialLimits, MAX_VALUATION_AGE_MS, type UsdUpperBound } from "./financial-limits.mts";
import type { TransactionIntent } from "./intent.mts";
import type { OrderRequest, OrderResult } from "./jupiter-adapter.mts";
import { OFFLINE_SWAP_FIXTURE_PROGRAM } from "./jupiter-contract.mts";
import { inspectV0Transaction, type ResolvedTransaction, type WireExpectations } from "./wire.mts";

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
  readonly absent?: true;
  readonly tokenData?: string;
  readonly token?: { readonly mint: string; readonly authority: string; readonly atoms: string };
}

interface TokenTransfer {
  readonly from: string;
  readonly to: string;
  readonly mint: string;
  readonly atoms: string;
}

/** All fields are supplied by server-owned offline evidence adapters. */
export interface InvestmentEvidence {
  readonly userId: string;
  readonly associatedWallets: readonly string[];
  readonly assetId: string;
  readonly direction: "buy" | "sell";
  readonly sizing: { readonly kind: "exact" } | { readonly kind: "quantity"; readonly quantity: string } | { readonly kind: "max" };
  readonly assetMint: MintAmountEvidence;
  readonly mintSecurity: { readonly paused: boolean; readonly defaultFrozen: boolean; readonly activeTransferHook: boolean;
    readonly accountExtensions: readonly number[] };
  readonly balance: { readonly network: "mainnet"; readonly wallet: string; readonly account: string;
    readonly mint: string; readonly atoms: string; readonly observedAt: number; readonly expiresAt: number };
  readonly quoteUntil: number;
  readonly approvalUntil: number;
  readonly policy: { readonly version: string; readonly maximumSlippageBps: number; readonly maximumPriceImpactBps: number;
    readonly maximumTradingCostBps: number; readonly maximumNetworkLamports: string; readonly maximumRentLamports: string };
  readonly rent: { readonly effectiveLamports: string; readonly tokenAccountSize: number } | null;
}

export interface FixtureEconomics {
  readonly investment?: InvestmentEvidence;
  readonly wire: WireExpectations;
  readonly lifetime: {
    readonly network: "mainnet";
    readonly blockHeight: string;
    readonly blockhash?: string;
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

async function checkAccounts(
  accounts: FixtureEconomics["plan"]["accounts"], evidence: FixtureEconomics,
  wallet: string, order: Extract<OrderResult, { kind: "transaction" }>["order"], networkFees: bigint, feePayer: string,
) {
  const { before, after } = evidence.simulation;
  const { plan, mints } = evidence;
  if (before.length !== accounts.length || after.length !== accounts.length) throw new Error("incomplete-account-evidence");
  const knownAccounts = new Map(accounts.map((account, i) => [account.address, { ...account, before: before[i] }]));
  const investment = evidence.investment;
  const rent = u64(investment?.rent?.effectiveLamports ?? "0");
  const creation = investment?.rent;
  const outputOwner = investment?.direction === "buy" ? tokenPrograms[1] : TOKEN_PROGRAM;
  for (const mint of [order.inputMint, order.outputMint]) {
    const verified = mints.get(mint);
    if (mint === SOL_FEE_MINT || verified?.address !== mint || verified.programOwner !== (investment?.assetMint.mint === mint ? tokenPrograms[1] : TOKEN_PROGRAM) ||
        verified.initialized !== true) throw new Error("unverified-mint");
  }
  const input = knownAccounts.get(plan.inputAccount);
  const output = knownAccounts.get(plan.outputAccount);
  const outputState = creation && output ? after[accounts.findIndex(account => account.address === plan.outputAccount)] : output?.before;
  if (input?.before.token?.mint !== order.inputMint || input?.before.token?.authority !== wallet ||
      outputState?.token?.mint !== order.outputMint || outputState?.token?.authority !== wallet) {
    throw new Error("invalid-wallet-token-account");
  }
  const tokenDeltas = new Map<string, bigint>();
  const transfers = plan.platformFee ? [...plan.transfers, plan.platformFee] : plan.transfers;
  if (investment) {
    const maker = order.maker!;
    const [debit, credit] = plan.transfers;
    const makerInput = knownAccounts.get(debit?.to)?.before.token;
    const makerOutput = knownAccounts.get(credit?.from)?.before.token;
    const writable = new Set([wallet, maker, order.fees.rentPayer ?? "", plan.inputAccount, plan.outputAccount, debit?.to, credit?.from]);
    if (plan.transfers.length !== 2 || plan.platformFee || debit.from !== plan.inputAccount || credit.to !== plan.outputAccount ||
        makerInput?.authority !== maker || makerOutput?.authority !== maker || credit.mint !== order.outputMint ||
        debit.mint !== order.inputMint || accounts.some(account => account.writable && !writable.has(account.address))) {
      throw new Error("unexpected-investment-accounts-or-transfers");
    }
    for (const [account, mint, tokenOwner] of [
      [plan.inputAccount, order.inputMint, wallet], [plan.outputAccount, order.outputMint, wallet],
      [debit.to, order.inputMint, maker], [credit.from, order.outputMint, maker],
    ]) {
      const program = mint === investment.assetMint.mint ? tokenPrograms[1] : TOKEN_PROGRAM;
      const [ata] = await findAssociatedTokenPda({ owner: address(tokenOwner), mint: address(mint), tokenProgram: address(program) });
      if (account !== ata) throw new Error("unexpected-investment-token-address");
    }
  }
  let offset = 0;
  if (creation) {
    const payer = order.fees.rentPayer!;
    const [ata] = await findAssociatedTokenPda({ owner: address(wallet), mint: address(order.outputMint), tokenProgram: address(outputOwner) });
    if (ata !== plan.outputAccount || !output?.writable || !knownAccounts.get(payer)?.writable || !output.before.absent ||
        output.before.programOwner !== SYSTEM_PROGRAM || output.before.token || u64(output.before.lamports) !== BigInt(0) ||
        !rent || creation.tokenAccountSize !== (outputOwner === TOKEN_PROGRAM ? 165 :
          166 + investment!.mintSecurity.accountExtensions.reduce((size, id) => size + (id === 15 ? 5 : 4), 0))) {
      throw new Error("unverified-associated-account-creation");
    }
    const create = Buffer.alloc(52);
    create.writeBigUInt64LE(rent, 4);
    create.writeBigUInt64LE(BigInt(creation.tokenAccountSize), 12);
    create.set(getAddressEncoder().encode(address(outputOwner)), 20);
    const initialize = Buffer.concat([Buffer.of(18), Uint8Array.from(getAddressEncoder().encode(address(wallet)))]);
    const instructions = [
      { program: SYSTEM_PROGRAM, accounts: [payer, ata], dataHex: toHex(create) },
      ...(outputOwner === TOKEN_PROGRAM ? [] : [{ program: outputOwner, accounts: [ata], dataHex: "16" }]),
      { program: outputOwner, accounts: [ata, order.outputMint], dataHex: toHex(initialize) },
    ];
    offset = instructions.length;
    if (!instructions.every((instruction, i) => evidence.simulation.inner[i] &&
        sameInstruction(evidence.simulation.inner[i].instruction, instruction))) throw new Error("unsupported-ata-creation-cpi");
  }
  if (evidence.simulation.inner.length !== transfers.length + offset) throw new Error("unsupported-cpi-effect");
  for (const [index, transfer] of transfers.entries()) {
    const from = knownAccounts.get(transfer.from);
    const to = knownAccounts.get(transfer.to);
    if (transfer.from === transfer.to || !from?.writable || !to?.writable ||
        from.before.token?.mint !== transfer.mint || (creation && transfer.to === plan.outputAccount ? outputState?.token?.mint : to.before.token?.mint) !== transfer.mint ||
        ![order.inputMint, order.outputMint].includes(transfer.mint)) throw new Error("unexpected-transfer");
    const atoms = u64(transfer.atoms);
    if (!atoms) throw new Error("empty-transfer");
    const scaled = investment?.assetMint.mint === transfer.mint ? investment.assetMint : null;
    const data = new Uint8Array(scaled ? 10 : 9);
    data[0] = scaled ? 12 : 3;
    new DataView(data.buffer).setBigUint64(1, atoms, true);
    if (scaled) data[9] = scaled.decimals;
    const expectedCpi = { program: scaled ? tokenPrograms[1] : TOKEN_PROGRAM,
      accounts: scaled ? [transfer.from, transfer.mint, transfer.to, from.before.token.authority]
        : [transfer.from, transfer.to, from.before.token.authority], dataHex: toHex(data) };
    if (!sameInstruction(evidence.simulation.inner[index + offset].instruction, expectedCpi)) throw new Error("unsupported-cpi-effect");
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
    const created = Boolean(creation && account.address === plan.outputAccount);
    if (pre.address !== account.address || post.address !== account.address || post.absent ||
        (!created && (pre.absent || pre.programOwner !== post.programOwner || pre.nonBalanceDataHash !== post.nonBalanceDataHash)) ||
        !/^[a-f0-9]{64}$/u.test(pre.nonBalanceDataHash) || !/^[a-f0-9]{64}$/u.test(post.nonBalanceDataHash) ||
        ((account.address === wallet || account.address === feePayer || account.address === order.fees.rentPayer) && pre.programOwner !== SYSTEM_PROGRAM)) throw new Error("unexpected-account-change");
    const lamportDelta = u64(post.lamports) - u64(pre.lamports);
    const expectedLamports = (account.address === feePayer ? -networkFees : BigInt(0)) +
      (account.address === order.fees.rentPayer ? -rent : BigInt(0)) + (created ? rent : BigInt(0));
    if (lamportDelta !== expectedLamports) throw new Error("unexpected-sol-debit");
    if ((!created && !!pre.token !== !!post.token) ||
        ([TOKEN_PROGRAM, tokenPrograms[1]].includes(post.programOwner) && !post.token)) throw new Error("unsupported-token-account");
    if (!post.token) continue;
    const expectedTokenProgram = post.token.mint === investment?.assetMint.mint ? tokenPrograms[1] : TOKEN_PROGRAM;
    if (post.programOwner !== expectedTokenProgram || (!created && (pre.token?.mint !== post.token.mint ||
        pre.token.authority !== post.token.authority))) throw new Error("unexpected-token-authority");
    address(post.token.authority);
    address(post.token.mint);
    if (investment) {
      const isStock = post.token.mint === investment.assetMint.mint;
      const leg = { mint: post.token.mint, tokenProgram: expectedTokenProgram,
        decimals: isStock ? investment.assetMint.decimals : walletNetworks.mainnet.usdcDecimals };
      for (const state of created ? [post] : [pre, post]) {
        if (!state.tokenData || !state.token ||
            verifyInvestmentTokenSnapshot(state.tokenData, leg, state.token.authority, state.token.atoms,
              isStock ? investment.mintSecurity.accountExtensions : []) !== state.nonBalanceDataHash) {
          throw new Error("unverified-investment-token-state");
        }
      }
    }
    const delta = u64(post.token.atoms) - u64(pre.token?.atoms ?? "0");
    if (delta !== (tokenDeltas.get(account.address) ?? BigInt(0))) throw new Error("unexpected-token-movement");
    if (account.address === plan.inputAccount) {
      if (delta !== -u64(order.inputAtoms)) throw new Error("wrong-input-amount");
    } else if (account.address === plan.outputAccount) {
      received = delta;
    } else if (post.token.authority === wallet && delta !== BigInt(0)) {
      throw new Error("unexpected-wallet-token-movement");
    }
  }
  if ((investment && received !== u64(order.outputAtoms)) || received < u64(order.minimumOutputAtoms) || received > u64(plan.maximumOutputAtoms)) {
    throw new Error("output-outside-approved-range");
  }
}

function investmentTerms(e: InvestmentEvidence, input: PreparationInput,
  wire: ResolvedTransaction) {
  const { result: { order }, evidence, wallet, userId, now, id, request } = input;
  const { assetMint, direction, balance, policy } = e;
  const settlement = walletNetworks.mainnet;
  const security = e.mintSecurity;
  if (security.paused !== false || security.defaultFrozen !== false || security.activeTransferHook !== false ||
      !security.accountExtensions.includes(7) ||
      new Set(security.accountExtensions).size !== security.accountExtensions.length ||
      security.accountExtensions.some(extension => ![7, 15, 27].includes(extension))) {
    throw new Error("unsupported-mint-transfer-state");
  }
  const buying = direction === "buy";
  if (!e.assetId || !["buy", "sell"].includes(direction) || e.userId !== userId || !e.associatedWallets.includes(wallet) ||
      assetMint.cluster !== "mainnet" || assetMint.tokenProgram !== tokenPrograms[1] || assetMint.mint === settlement.usdcMint ||
      order.inputMint !== (buying ? settlement.usdcMint : assetMint.mint) ||
      order.outputMint !== (buying ? assetMint.mint : settlement.usdcMint)) throw new Error("unverified-investment-identity");

  const pre = evidence.simulation.before.find(account => account.address === balance.account);
  fresh(balance.observedAt, now);
  const available = u64(balance.atoms);
  const spend = u64(order.inputAtoms);
  if (balance.network !== "mainnet" || balance.wallet !== wallet || balance.mint !== order.inputMint ||
      balance.account !== evidence.plan.inputAccount || pre?.token?.atoms !== balance.atoms || !spend || spend > available) {
    throw new Error("unverified-investment-balance");
  }
  const sizedAtoms = e.sizing.kind === "max" ? balance.atoms : e.sizing.kind === "quantity"
    ? investmentUiToRawAtoms(e.sizing.quantity, assetMint, now) : order.inputAtoms;
  if ((!["exact", "quantity", "max"].includes(e.sizing.kind)) ||
      (buying && e.sizing.kind !== "exact") || sizedAtoms !== order.inputAtoms) throw new Error("changed-investment-size");

  const fees = order.fees;
  if (evidence.lifetime.blockhash !== wire.recentBlockhash ||
      !fees.mint || fees.bps === null) throw new Error("incomplete-investment-evidence");
  const maker = order.maker;
  const sponsor = wire.signers[1];
  if (order.router !== "jupiterz" || !maker || wire.feePayer !== maker ||
      wire.signers.length !== 3 || wire.signers[2] !== wallet || wire.lookupTableAddresses.length ||
      wire.occupiedSignatureSlots[2] || fees.gasless !== true || fees.signaturePayer !== maker ||
      (fees.priorityPayer !== null && fees.priorityPayer !== maker) ||
      (fees.priorityLamports !== "0" && fees.priorityPayer !== maker) ||
      (e.rent ? fees.rentPayer !== sponsor : fees.rentPayer !== null && fees.rentPayer !== sponsor)) {
    throw new Error("unsupported-sponsored-signer-or-payer");
  }
  const signatureFee = u64(fees.signatureLamports);
  const priorityFee = u64(fees.priorityLamports);
  const reportedRent = u64(fees.rentLamports);
  const effectiveRent = u64(e.rent?.effectiveLamports ?? "0");
  const expectedRentDifference = buying && e.rent ? BigInt(71_120) : BigInt(0);
  if (!signatureFee || signatureFee + priorityFee > u64(policy.maximumNetworkLamports) ||
      effectiveRent > u64(policy.maximumRentLamports) ||
      (effectiveRent - reportedRent !== BigInt(0) && effectiveRent - reportedRent !== expectedRentDifference) ||
      (!e.rent && reportedRent !== BigInt(0)) ||
      (e.rent && (!effectiveRent || !reportedRent)) ||
      (fees.platformAtoms !== null && fees.platformAtoms !== "0") ||
      fees.bps > integer(policy.maximumTradingCostBps, 0, 10_000) ||
      request.maxSlippageBps > integer(policy.maximumSlippageBps, 0, 10_000) ||
      request.maxPriceImpactBps > integer(policy.maximumPriceImpactBps, 0, 10_000) ||
      !/^[A-Za-z0-9_.-]{1,64}$/u.test(policy.version)) throw new Error("investment-cost-or-policy-unverified");

  const validity = { quote: e.quoteUntil, providerOrder: order.expiresAt, mint: assetMint.validUntil,
    blockhash: evidence.lifetime.expiresAt, simulation: evidence.simulation.observedAt + MAX_FIXTURE_AGE_MS,
    balance: Math.min(balance.expiresAt, balance.observedAt + MAX_FIXTURE_AGE_MS), approval: e.approvalUntil };
  for (const deadline of Object.values(validity)) {
    if (deadline === null || integer(deadline, 0) <= now) throw new Error("expired-investment-evidence");
  }

  const scale = mintQuantityRatio("1", assetMint, now);
  const shares = mintQuantityRatio(buying ? order.outputAtoms : order.inputAtoms, assetMint, now);
  if (shares.numerator === BigInt(0)) throw new Error("invalid-investment-price");
  const cash = u64(buying ? order.inputAtoms : order.outputAtoms);
  const effectivePrice = { numerator: String(cash * shares.denominator),
    denominator: String(shares.numerator * BigInt(10) ** BigInt(settlement.usdcDecimals)) };
  return {
    operationId: id, userId, wallet, network: input.network, assetId: e.assetId, direction,
    inputMint: order.inputMint, outputMint: order.outputMint, inputAtoms: order.inputAtoms,
    expectedOutputAtoms: order.outputAtoms, minimumOutputAtoms: order.minimumOutputAtoms,
    settlementMint: settlement.usdcMint, effectivePrice, assetDecimals: assetMint.decimals,
    assetMint: assetMint.mint, quantityScale: { numerator: String(scale.numerator), denominator: String(scale.denominator) },
    costs: { tradingRateBps: fees.bps, tradingFeeMint: fees.mint, reportedTradingFeeAtoms: fees.platformAtoms,
      separatelyDebitedTradingAtoms: "0", signatureLamports: fees.signatureLamports, signaturePayer: maker,
      priorityLamports: fees.priorityLamports, priorityPayer: fees.priorityPayer,
      effectiveRentLamports: String(effectiveRent), reportedRentLamports: fees.rentLamports, rentPayer: fees.rentPayer,
      userPayableAdditionalLamports: "0" },
    mintSecurity: { paused: security.paused, defaultFrozen: security.defaultFrozen, activeTransferHook: security.activeTransferHook,
      accountExtensions: security.accountExtensions.toSorted((a, b) => a - b) },
    providerRequestId: order.requestId, messageCommitment: wire.messageCommitment, blockhash: wire.recentBlockhash,
    lastValidBlockHeight: evidence.lifetime.lastValidBlockHeight, signers: [...wire.signers],
    policy: { version: policy.version, maximumSlippageBps: policy.maximumSlippageBps,
      maximumPriceImpactBps: policy.maximumPriceImpactBps, maximumTradingCostBps: policy.maximumTradingCostBps,
      maximumNetworkLamports: policy.maximumNetworkLamports, maximumRentLamports: policy.maximumRentLamports },
    validity,
  };
}

export type PreparedInvestmentTerms = NonNullable<Awaited<ReturnType<typeof prepareOfflineJupiterIntent>>["terms"]>;

type PreparationInput = {
  readonly id: string;
  readonly userId: string;
  readonly wallet: string;
  readonly network: "mainnet";
  readonly request: OrderRequest;
  readonly result: Extract<OrderResult, { kind: "transaction" }>;
  readonly evidence: FixtureEconomics;
  readonly now: number;
};

/** Offline evidence only. An exact fixture trace does not establish any real router schema. */
export async function prepareOfflineJupiterIntent(input: PreparationInput) {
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
  const investment = evidence.investment;
  const terms = investment ? investmentTerms(investment, input, inspection) : null;
  if (!terms) {
    if (order.fees.sponsored || inspection.feePayer !== wallet) throw new Error("unexpected-sponsorship");
    if (inspection.signers.length !== 1 || inspection.signers[0] !== wallet) throw new Error("unapproved-additional-signer");
    if (order.fees.signaturePayer !== wallet || order.fees.priorityPayer && order.fees.priorityPayer !== wallet ||
        order.fees.rentPayer && order.fees.rentPayer !== wallet) throw new Error("unexpected-fee-payer");
  }
  if (order.router === "dflow" || order.router === "okx" || order.router !== plan.router || !plan.topLevel.length || simulation.succeeded !== true ||
      plan.accounts.length !== inspection.accounts.length ||
      !inspection.accounts.every((account, i) => account.address === plan.accounts[i].address &&
        account.writable === plan.accounts[i].writable && account.signer === plan.accounts[i].signer)) {
    throw new Error("unverified-router-or-accounts");
  }
  const topLevel = inspection.instructions.map(instruction => ({
    program: instruction.program, accounts: instruction.accounts.map(account => account.address),
    dataHex: toHex(instruction.data ?? []),
  }));
  if (topLevel.length !== plan.topLevel.length || (terms && topLevel.length !== 1) ||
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
  if (!order.fees.mint || order.fees.bps === null) throw new Error("unexpected-fees");
  if (signatureFee !== u64(order.fees.signatureLamports) || priorityFee !== u64(order.fees.priorityLamports) ||
      networkFees > u64(plan.maxFeeLamports) || (!terms && u64(order.fees.rentLamports) !== BigInt(0)) ||
      (terms ? platformAtoms !== BigInt(0) : platformAtoms !== u64(order.fees.platformAtoms)) ||
      (plan.platformFee && plan.platformFee.mint !== order.fees.mint) ||
      order.fees.bps !== integer(plan.feeBps, 0, 10_000)) throw new Error("unexpected-fees");

  const benchmark = u64(plan.benchmarkOutputAtoms);
  const quote = u64(order.outputAtoms);
  const maxImpact = integer(request.maxPriceImpactBps, 0, 10_000);
  const impact = benchmark > quote ? benchmark - quote : quote - benchmark;
  const minimum = u64(order.minimumOutputAtoms);
  const slippage = integer(order.slippageBps, 0, integer(request.maxSlippageBps, 0, 10_000));
  integer(order.priceImpactBps, 0, 10_000);
  if (!minimum || minimum > quote || minimum < quote * BigInt(10_000 - slippage) / BigInt(10_000) ||
      !benchmark || impact * BigInt(10_000) > benchmark * BigInt(maxImpact) || order.priceImpactBps > maxImpact ||
      u64(plan.enforcedMinimumOutputAtoms) !== u64(order.minimumOutputAtoms) ||
      u64(plan.maximumOutputAtoms) < quote) throw new Error("unverified-trade-bounds");

  await checkAccounts(inspection.accounts, evidence, wallet, order, networkFees, inspection.feePayer);
  const fees = [{ mint: SOL_FEE_MINT, maximumAtoms: terms ? "0" : String(networkFees) }];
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
  }, Math.min(expiresAt, nextUtcDay, ...Object.values(terms?.validity ?? {}).filter(value => value !== null)));
  if (validUntil <= now) throw new Error("valuation-unavailable");
  const intent: TransactionIntent = {
    id, userId, wallet, network: input.network, operation: "swap", inputMint: order.inputMint,
    outputMint: order.outputMint, inputAtoms: order.inputAtoms, quotedOutputAtoms: order.outputAtoms,
    minimumOutputAtoms: order.minimumOutputAtoms, slippageBps: order.slippageBps, maxPriceImpactBps: maxImpact,
    fees, providerRequestId: order.requestId, messageCommitment: inspection.messageCommitment,
    blockhash: inspection.recentBlockhash, lastValidBlockHeight: lifetime.lastValidBlockHeight,
    expiresAt: validUntil, status: "prepared", createdAt: now, updatedAt: now,
  };
  return { intent, terms, exposureMicrodollars, maximumOutputAtoms: plan.maximumOutputAtoms, eligibleForExecution: false as const };
}
