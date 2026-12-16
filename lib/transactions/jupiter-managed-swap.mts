import { address, type Base64EncodedWireTransaction, type createSolanaRpc, type Slot, type TransactionMessageBytesBase64 } from "@solana/kit";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { object, tokenPrograms } from "../xstocks/catalog.mts";
import { u64 } from "./amounts.mts";
import { slippageFloor } from "./jupiter-contract.mts";
import { checkLoadedAddresses, EvidenceFailure, outputAccountLayout, requireEvidence, rpcInteger,
  snapshot, tokenRows, tokenSnapshot, type SimulationRpc } from "./jupiter-simulation.mts";
import { cpiCommitment, readFinalizedBalanceEffects } from "./jupiter-balance-effects.mts";
import { decodeV0Transaction, type ResolvedTransaction } from "./wire.mts";

export const JUPITER_SWAP_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const dflowSwapProgram = "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH";
const okxSwapProgram = "proVF4pMXVaYqmy4NjniPh4pqKNfMmsihgd4wdkCX3u";
const eventAuthority = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
const computeProgram = "ComputeBudget111111111111111111111111111111";
const zero = BigInt(0);
type Leg = { ata: string; mint: string; tokenProgram: string; decimals: number };
type Terms = { taker: string; input: Leg; output: Leg; inputAtoms: string; outputAtoms: string; minimumOutputAtoms: string;
  slippageBps: number; feeBps: number; platformFeeBps?: number; feeMint?: string;
  signatureFee: number; priorityFee: number; rentPayer: string | null };

/**
 * Authorization for the platform fee that a managed ExactIn route may sweep
 * from the taker's output token account. A destination must be established
 * from verified transaction and simulation evidence before authorization.
 */
export type ManagedFeeAuthorization = {
  /** Total order fee rate. */
  rateBps: number;
  /** Jupiter platform fee rate, reported separately by the order. */
  platformRateBps: number;
  mint: string;
  tokenProgram: string;
  destination: string | null;
  /** Total fee rate decoded from the approved swap instruction data. */
  instructionRateBps: number;
};
type Rpc = SimulationRpc & Pick<ReturnType<typeof createSolanaRpc>, "getFeeForMessage">;
type Instruction = ResolvedTransaction["instructions"][number];

/**
 * The ExactIn V2 layout puts total fee economics before the route vector.
 * Jupiter owns the vector ABI and its downstream liquidity selection.
 */
export function readManagedSwapIntent(ix: Instruction, terms: Terms) {
  const { accounts } = ix;
  const data = Buffer.from(ix.data ?? []);
  const discriminator = data.subarray(0, 8).toString("hex");
  requireEvidence(ix.program !== dflowSwapProgram, "managed-exact-input-unestablished");
  if (ix.program === okxSwapProgram) {
    requireEvidence(discriminator === "f8c69e91e17587c8", "managed-okx-commission-unverified");
    // The on-chain IDL's commission-free swap has fixed ExactIn fields
    // before its route vector. The configurable commission forms need their
    // own verified net-output semantics before they can use this validator.
    requireEvidence(data.length > 38 && data.readUInt32LE(34) > 0, "invalid-managed-route-data");
    requireEvidence(data.readBigUInt64LE(16) === u64(terms.inputAtoms) &&
      data.readBigUInt64LE(24) === u64(terms.outputAtoms) && data.readUInt16LE(32) === terms.slippageBps &&
      slippageFloor(u64(terms.outputAtoms), terms.slippageBps) >= u64(terms.minimumOutputAtoms),
    "unverified-managed-swap-bounds");
    const minimum = slippageFloor(u64(terms.outputAtoms), terms.slippageBps);
    const fixed = [terms.taker, terms.input.ata, terms.output.ata, terms.input.mint, terms.output.mint, null, ix.program];
    requireEvidence(accounts.length >= fixed.length && fixed.every((key, i) => key === null || accounts[i].address === key) &&
      accounts[0].signer && accounts[1].writable && accounts[2].writable &&
      accounts.every((key, i) => (!key.signer || key.address === terms.taker && (i === 0 || i >= fixed.length)) &&
        (![terms.input.mint, terms.output.mint].includes(key.address) || !key.writable)), "unexpected-managed-route-accounts");
    return { minimumOutputAtoms: String(minimum), feeAccount: null, instructionFeeBps: 0 };
  }
  const shared = discriminator === "d19853937cfed8e9";
  requireEvidence(ix.program === JUPITER_SWAP_PROGRAM && (shared || discriminator === "bb64facc31c4af14"),
    "unverified-managed-entrypoint");
  const offset = shared ? 9 : 8;
  // Each RoutePlanStepV2 has at least a swap tag, bps and two indexes.
  const vector = offset + 22;
  requireEvidence(data.length >= vector + 9, "invalid-managed-route-data");
  const count = data.readUInt32LE(vector);
  requireEvidence(count > 0 && count <= Math.floor((data.length - vector - 4) / 5), "invalid-managed-route-data");
  const expected = data.readBigUInt64LE(offset + 8);
  const slippage = data.readUInt16LE(offset + 16);
  const instructionFeeBps = data.readUInt16LE(offset + 18);
  const integratorFeeBps = data.readUInt16LE(offset + 20);
  const platformFeeBps = terms.platformFeeBps ?? 0;
  const netOutput = u64(terms.outputAtoms);
  // Input fees are included in the authorized total debit. Their exact split
  // from liquidity transfers is not inferred from the downstream route.
  const inputFee = terms.feeMint === terms.input.mint;
  // The instruction quotes gross output before the platform fee; the order's
  // outAmount is the net amount the taker receives. They may differ only by
  // the declared platform fee at the instruction's own rate and rounding.
  // Inclusive floor, allowing the on-chain program to impose a stricter bound.
  requireEvidence(data.readBigUInt64LE(offset) === u64(terms.inputAtoms) &&
    expected >= netOutput && expected - netOutput <= expected * BigInt(inputFee ? 0 : platformFeeBps) / BigInt(10_000) &&
    instructionFeeBps === terms.feeBps && platformFeeBps <= terms.feeBps &&
    integratorFeeBps === 0 && slippage === terms.slippageBps,
    "unverified-managed-swap-bounds");
  const grossMinimum = slippageFloor(expected, slippage);
  const minimum = inputFee ? grossMinimum : grossMinimum - grossMinimum * BigInt(platformFeeBps) / BigInt(10_000);

  const { input, output } = terms;
  const program = ix.program;
  const fixed = shared
    ? [null, terms.taker, input.ata, null, null, output.ata, input.mint, output.mint,
      input.tokenProgram, output.tokenProgram, null, program]
    : [terms.taker, input.ata, output.ata, input.mint, output.mint, input.tokenProgram, output.tokenProgram, null, eventAuthority, program];
  const start = shared ? 1 : 0;
  requireEvidence(accounts.length >= fixed.length && fixed.every((key, i) => key === null || accounts[i].address === key) &&
    accounts.every((key, i) => !key.signer || i === start || i >= fixed.length && key.address === terms.taker) &&
    accounts[start].signer && accounts[start + 1].writable && accounts[shared ? 5 : 2].writable &&
    accounts.filter(key => [input.mint, output.mint].includes(key.address)).every(key => !key.writable),
  "unexpected-managed-route-accounts");
  if (shared) {
    requireEvidence(!accounts[0].writable && [eventAuthority, ...(data[8] < 16 ? [accounts[0].address] : [])].includes(accounts[10].address) &&
      accounts[3].address !== input.ata && accounts[4].address !== output.ata &&
      accounts[4].address !== terms.taker && !accounts[4].signer, "unexpected-managed-route-accounts");
  } else {
    requireEvidence([program, output.ata].includes(accounts[7].address) ||
      accounts[7].address !== terms.taker && !accounts[7].signer, "unexpected-managed-route-accounts");
  }
  // Neither V2 fixed account position identifies an authorized fee recipient.
  return { minimumOutputAtoms: String(minimum), feeAccount: null, instructionFeeBps };
}

export function inspectManagedInstructions(wire: ResolvedTransaction, terms: Terms, outputExists: boolean): {
  routeIndex: number; setupIndex: number; setupPayer: string | null; priority: bigint; minimumOutputAtoms: string;
  feeAccount: string | null; instructionFeeBps: number;
} {
  let routeIndex = -1;
  let setupIndex = -1;
  let setupPayer: string | null = null;
  let minimumOutputAtoms: string | undefined;
  let feeAccount: string | null = null;
  let instructionFeeBps = 0;
  const compute = new Set<number>();
  let limit = zero;
  let price = zero;
  wire.instructions.forEach((ix, index) => {
    const data = Buffer.from(ix.data ?? []);
    if (ix.program === computeProgram && ix.accounts.length === 0 && routeIndex < 0 &&
        data[0] >= 1 && data[0] <= 4 && data.length === (data[0] === 3 ? 9 : 5)) {
      requireEvidence(!compute.has(data[0]), "duplicate-compute-budget-instruction");
      compute.add(data[0]);
      if (data[0] === 2) limit = BigInt(data.readUInt32LE(1));
      if (data[0] === 3) price = data.readBigUInt64LE(1);
      return;
    }
    if (ix.program === ASSOCIATED_TOKEN_PROGRAM_ADDRESS && setupIndex < 0 && routeIndex < 0) {
      const [payer, ata, owner, mint, system, token] = ix.accounts;
      requireEvidence((data.length === 0 && !outputExists || data.length === 1 && data[0] === 1) &&
        ix.accounts.length === 6 && payer.signer && payer.writable && payer.address === (terms.rentPayer ?? wire.feePayer) &&
        ata.address === terms.output.ata && ata.writable && owner.address === terms.taker && mint.address === terms.output.mint &&
        system.address === SYSTEM_PROGRAM_ADDRESS && token.address === terms.output.tokenProgram,
      "unexpected-ata-create");
      setupIndex = index;
      setupPayer = payer.address;
      return;
    }
    requireEvidence(routeIndex < 0, "unexpected-managed-instruction");
    const intent = readManagedSwapIntent(ix, terms);
    minimumOutputAtoms = intent.minimumOutputAtoms;
    feeAccount = intent.feeAccount;
    instructionFeeBps = intent.instructionFeeBps;
    routeIndex = index;
  });
  requireEvidence(routeIndex >= 0 && (outputExists || setupIndex >= 0), "unverified-managed-entrypoint");
  requireEvidence(!compute.has(2) || limit > zero && limit <= BigInt(1_400_000), "unsupported-compute-limit");
  requireEvidence(price === zero || limit > zero, "priority-fee-not-independently-derived");
  const priority = (limit * price + BigInt(999_999)) / BigInt(1_000_000);
  requireEvidence(priority === BigInt(terms.priorityFee), "unverified-priority-fee-or-tip");
  requireEvidence(minimumOutputAtoms !== undefined, "unverified-managed-swap-bounds");
  return { routeIndex, setupIndex, setupPayer, priority, minimumOutputAtoms, feeAccount, instructionFeeBps };
}

type Evidence = Terms & {
  assertionTargets?: ReadonlySet<string>;
  onSimulationError?: (error: unknown) => void;
  wire: ResolvedTransaction; encoded: string; outputExists: boolean; outputAccountExtensions: readonly number[];
  minContextSlot: Slot; expiresAt: number; now: () => number; requestSignal?: AbortSignal;
};

export type ManagedTrace = {
  grossOutputAtoms: bigint; platformFeeAtoms: bigint; netOutputAtoms: bigint; feeDestination: string | null;
};

/**
 * Validate the complete wallet-facing CPI trace and return the gross credit,
 * the authorized platform-fee sweep and the net credit. Fee authorization is
 * mandatory for a sweep: an operation without it preserves the historical
 * no-sweep semantics and cannot pay a platform fee.
 */
export function inspectManagedTrace(groups: unknown, plan: Pick<ReturnType<typeof inspectManagedInstructions>, "routeIndex" | "setupIndex" | "setupPayer"> & {
  minimumOutputAtoms?: string;
}, e: ManagedEffects["terms"], rent: bigint, size: number, discoverFee = false): ManagedTrace {
  const { input, output, taker } = e;
  const fee = e.fee;
  const platformRateBps = fee?.platformRateBps ?? 0;
  const totalRateBps = fee?.rateBps ?? 0;
  requireEvidence(platformRateBps <= totalRateBps, "unexpected-managed-platform-fee");
  requireEvidence(Array.isArray(groups) && groups.length === (rent ? 2 : 1), "unsupported-cpi-groups");
  let spent = zero;
  let received = zero;
  let platformFee = zero;
  let feeDestination: string | null = null;
  if (rent) {
    const setup = object(groups[0]);
    requireEvidence(rpcInteger(setup.index) === BigInt(plan.setupIndex) && Array.isArray(setup.instructions) &&
      setup.instructions.length === 4, "unexpected-ata-creation-cpi");
    const [sizing, create, immutable, init] = setup.instructions.map(item => {
      const row = object(item);
      const { type, info } = object(row.parsed);
      return { program: row.programId, type, info };
    });
    const creation = object(create.info);
    const initialization = object(init.info);
    requireEvidence(sizing.program === output.tokenProgram && sizing.type === "getAccountDataSize" && object(sizing.info).mint === output.mint &&
      create.program === SYSTEM_PROGRAM_ADDRESS && create.type === "createAccount" && creation.source === plan.setupPayer &&
      creation.newAccount === output.ata && creation.owner === output.tokenProgram &&
      rpcInteger(creation.space) === BigInt(size) && rpcInteger(creation.lamports) === rent &&
      immutable.program === output.tokenProgram && immutable.type === "initializeImmutableOwner" && object(immutable.info).account === output.ata &&
      init.program === output.tokenProgram && init.type === "initializeAccount3" && initialization.account === output.ata &&
      initialization.owner === taker && initialization.mint === output.mint, "unexpected-ata-creation-cpi");
  }
  const route = object(groups.at(-1));
  requireEvidence(rpcInteger(route.index) === BigInt(plan.routeIndex) && Array.isArray(route.instructions) &&
    route.instructions.length <= 512, "unsupported-cpi-groups");
  const protectedKeys = new Set([taker, input.ata, output.ata]);
  for (const item of route.instructions) {
    const ix = object(item);
    const program = String(ix.programId);
    // The reviewed entry point owns the liquidity CPIs. Independently inspect
    // downstream token and System operations that can touch the wallet.
    if (program !== SYSTEM_PROGRAM_ADDRESS && !tokenPrograms.some(token => token === program)) continue;
    if (ix.parsed == null) {
      requireEvidence(Array.isArray(ix.accounts) && ix.accounts.every(key => typeof key === "string" && !protectedKeys.has(key)),
        "unverified-wallet-cpi");
      continue;
    }
    const parsed = object(ix.parsed);
    const info = object(parsed.info);
    if (!Object.values(info).some(key => typeof key === "string" && protectedKeys.has(key)) &&
        !Object.values(info).some(key => Array.isArray(key) && key.some(value => protectedKeys.has(value)))) continue;
    if ((parsed.type === "getAccountDataSize" || parsed.type === "amountToUiAmount") && tokenPrograms.some(token => token === program)) continue;
    const checked = parsed.type === "transferChecked";
    const transfer = checked || parsed.type === "transfer";
    const amount = checked ? object(info.tokenAmount) : { amount: info.amount };
    // Managed ExactIn routes may collect their declared platform fee from the
    // output account after crediting it. This is not a second wallet debit:
    // the fee is bounded by the order's own rate and deducted from net output.
    const feeDebit = transfer && info.source === output.ata && info.authority === taker &&
      typeof info.destination === "string" && !protectedKeys.has(info.destination);
    if (feeDebit) {
      // A sweep is admitted only under the fee authorization persisted with
      // this operation, and only to the destination named by the approved
      // instruction. A bare non-protected account is not evidence of a fee.
      requireEvidence(fee !== undefined && fee.mint === output.mint && fee.platformRateBps > 0 &&
        (fee.destination === info.destination || discoverFee && fee.destination === null) &&
        (feeDestination === null || feeDestination === info.destination),
        "unexpected-managed-platform-fee");
      requireEvidence(program === output.tokenProgram && (checked || program === tokenPrograms[0]),
        "unexpected-wallet-cpi");
      requireEvidence(!checked || info.mint === output.mint && rpcInteger(amount.decimals) === BigInt(output.decimals),
        "unexpected-wallet-cpi");
      feeDestination = String(info.destination);
      platformFee += u64(amount.amount);
      continue;
    }
    const debit = info.source === input.ata && info.authority === taker && typeof info.destination === "string" && !protectedKeys.has(info.destination);
    const credit = info.destination === output.ata && typeof info.source === "string" && !protectedKeys.has(info.source);
    const leg = debit ? input : output;
    requireEvidence((debit || credit) && program === leg.tokenProgram && typeof info.source === "string" &&
      typeof info.destination === "string" && (checked || parsed.type === "transfer" && program === tokenPrograms[0]),
    "unexpected-wallet-cpi");
    requireEvidence(!checked || info.mint === leg.mint && rpcInteger(amount.decimals) === BigInt(leg.decimals), "unexpected-wallet-cpi");
    if (debit) spent += u64(amount.amount);
    else received += u64(amount.amount);
  }
  // The instruction's own floor and the provider threshold are both
  // independently enforced; the effective authorization is their greater.
  const effective = e.effectiveMinimumOutputAtoms === undefined ? u64(e.minimumOutputAtoms) :
    u64(e.effectiveMinimumOutputAtoms);
  const authorized = plan.minimumOutputAtoms === undefined ? effective :
    u64(plan.minimumOutputAtoms) > effective ? u64(plan.minimumOutputAtoms) : effective;
  requireEvidence(platformFee <= received * BigInt(platformRateBps) / BigInt(10_000), "unexpected-managed-platform-fee");
  // platformFeeAtoms represents an output sweep. For input fees, the exact
  // debit check below covers all wallet transfers, including any fee.
  requireEvidence(!discoverFee || platformRateBps === 0 || fee?.mint === input.mint || feeDestination !== null, "unexpected-managed-platform-fee");
  const netReceived = received - platformFee;
  requireEvidence(spent === u64(e.inputAtoms) && netReceived >= authorized, "unexpected-managed-swap-effects");
  return { grossOutputAtoms: received, platformFeeAtoms: platformFee, netOutputAtoms: netReceived, feeDestination };
}

/** Backward-compatible net-output projection used by existing callers. */
export function validateManagedTrace(groups: unknown, plan: Pick<ReturnType<typeof inspectManagedInstructions>, "routeIndex" | "setupIndex" | "setupPayer"> & {
  minimumOutputAtoms?: string;
}, e: ManagedEffects["terms"], rent: bigint, size: number) {
  return inspectManagedTrace(groups, plan, e, rent, size).netOutputAtoms;
}

export type ManagedTerms = Pick<Terms, "input" | "output" | "taker" | "inputAtoms" | "minimumOutputAtoms"> & {
  /** Greater of the instruction-derived floor and the provider threshold. */
  effectiveMinimumOutputAtoms?: string;
  /** Absent only for genuine operations that predate fee-sweep support. */
  fee?: ManagedFeeAuthorization;
};

export type ManagedEffects = {
  terms: ManagedTerms;
  plan: Pick<ReturnType<typeof inspectManagedInstructions>, "routeIndex" | "setupIndex" | "setupPayer"> & {
    /** Instruction-derived minimum output, independently of the provider. */
    minimumOutputAtoms?: string;
  };
  rentLamports: string;
  size: number;
  feeLamports: string;
};

export function managedBalanceEffects(effects: ReturnType<typeof readFinalizedBalanceEffects>, evidence: ManagedEffects,
  assertionTargets?: ReadonlySet<string>) {
  const { terms, plan, feeLamports, rentLamports } = evidence;
  const rent = u64(rentLamports);
  const fee = terms.fee;
  const effectiveMinimum = terms.effectiveMinimumOutputAtoms === undefined ? u64(terms.minimumOutputAtoms)
    : u64(terms.effectiveMinimumOutputAtoms);
  requireEvidence(effects.status === "success" && effects.feeLamports === feeLamports, "unexpected-network-fee");
  let outputCredit = zero;
  let platformFee = zero;
  const normalized = effects.changes.map((change, index) => {
    const leg = change.address === terms.input.ata ? terms.input : change.address === terms.output.ata ? terms.output : null;
    const before = change.tokenBefore;
    const after = change.tokenAfter;
    const feeAccount = fee !== undefined && fee.platformRateBps > 0 && fee.destination !== null &&
      change.address === fee.destination;
    const lamports = (index === 0 ? -u64(feeLamports) : zero) -
      (change.address === plan.setupPayer ? rent : zero) + (change.address === terms.output.ata ? rent : zero);
    // The protected scope includes every signer through the verified payer/setup,
    // the wallet/user token accounts and the authorized fee destination.
    if (index === 0 || leg || feeAccount || [terms.taker, plan.setupPayer].includes(change.address)) {
      requireEvidence(change.lamports === String(lamports), "unexpected-managed-native-cost");
    }
    if (feeAccount) {
      requireEvidence(fee !== undefined && after?.owner !== terms.taker && after?.mint === fee.mint &&
        after?.program === fee.tokenProgram && after?.owner === before?.owner &&
        after?.mint === before?.mint && after?.program === before?.program,
      "unexpected-managed-fee-account");
      platformFee = u64(after?.atoms ?? "0") - u64(before?.atoms ?? "0");
      requireEvidence(platformFee >= zero, "unexpected-managed-fee-account");
      return null;
    }
    if (!leg) {
      if (assertionTargets?.has(change.address)) {
        requireEvidence(change.lamports === "0" && JSON.stringify(before) === JSON.stringify(after),
          "changed-assertion-target");
        return null;
      }
      requireEvidence(before?.owner !== terms.taker && after?.owner !== terms.taker, "unexpected-token-balance-accounts");
      return null;
    }
    const matches = (token: typeof before) => token?.owner === terms.taker && token.mint === leg.mint &&
      token.program === leg.tokenProgram && token.decimals === leg.decimals;
    requireEvidence(matches(after) && (leg === terms.output && rent > zero ? !before : matches(before)),
      "unexpected-managed-token-identity");
    const delta = u64(after?.atoms ?? "0") - u64(before?.atoms ?? "0");
    if (leg === terms.input) requireEvidence(delta === -u64(terms.inputAtoms), "unexpected-managed-input-debit");
    else {
      requireEvidence(delta >= effectiveMinimum, "managed-minimum-output-not-met");
      outputCredit = delta;
    }
    return [change.address, leg.mint, leg.tokenProgram, leg.decimals, change.lamports, before !== null, leg === terms.input ? String(delta) : String(effectiveMinimum)];
  });
  requireEvidence(outputCredit > zero && normalized.filter(Boolean).length === 2, "incomplete-managed-token-effects");
  requireEvidence(platformFee <= (outputCredit + platformFee) * BigInt(fee?.platformRateBps ?? 0) / BigInt(10_000),
    "unexpected-managed-platform-fee");
  return { commitment: cpiCommitment([feeLamports, terms.taker, normalized]), outputCreditAtoms: String(outputCredit),
    grossOutputAtoms: String(outputCredit + platformFee), platformFeeAtoms: String(platformFee),
    inputDebitAtoms: terms.inputAtoms, accountSetupLamports: rentLamports,
    userNetworkLamports: effects.changes[0].address === terms.taker ? feeLamports : "0",
    userSetupLamports: plan.setupPayer === terms.taker ? rentLamports : "0" };
}

export async function simulateManagedSwap(rpc: Rpc, e: Evidence) {
  let phase = "instruction-policy";
  try {
    const { wire, taker, input, output } = e;
    const packet = decodeV0Transaction(e.encoded);
    requireEvidence(Buffer.from(packet.messageBytes).equals(wire.messageBytes), "packet-changed-or-signed");
    const plan = inspectManagedInstructions(wire, e, e.outputExists);
    const abortSignal = e.requestSignal ? AbortSignal.any([e.requestSignal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000);
    const { size, extensions } = outputAccountLayout(e);
    const feeAuthorization: ManagedFeeAuthorization = {
      rateBps: e.feeBps, platformRateBps: e.platformFeeBps ?? 0,
      mint: e.feeMint ?? output.mint, tokenProgram: e.feeMint === input.mint ? input.tokenProgram : output.tokenProgram,
      destination: plan.feeAccount, instructionRateBps: plan.instructionFeeBps,
    };
    const effectiveMinimum = u64(plan.minimumOutputAtoms) > u64(e.minimumOutputAtoms) ?
      u64(plan.minimumOutputAtoms) : u64(e.minimumOutputAtoms);
    const keys = [...new Set([...wire.signers.map(address), address(input.ata), address(output.ata)])];
    const writable = wire.accounts.filter(key => key.writable).map(key => address(key.address));
    requireEvidence(writable.length <= 100, "unverified-writable-account-scope");
    const simulationKeys = feeAuthorization.platformRateBps > 0 ? [...new Set([...keys, ...writable])] : keys.slice();
    requireEvidence(simulationKeys.length <= 100, "unverified-writable-account-scope");
    phase = "simulation-pre-accounts";
    const [permissions, pre, fee, rent, residual] = await Promise.all([
      rpc.getMultipleAccounts(writable, { encoding: "jsonParsed", commitment: "confirmed", minContextSlot: e.minContextSlot }).send({ abortSignal }),
      rpc.getMultipleAccounts(simulationKeys, { encoding: "base64", commitment: "confirmed", minContextSlot: e.minContextSlot }).send({ abortSignal }),
      rpc.getFeeForMessage(Buffer.from(packet.messageBytes).toString("base64") as TransactionMessageBytesBase64,
        { commitment: "confirmed", minContextSlot: e.minContextSlot }).send({ abortSignal }),
      e.outputExists ? zero : rpc.getMinimumBalanceForRentExemption(BigInt(size), { commitment: "confirmed" }).send({ abortSignal }),
      rpc.getMinimumBalanceForRentExemption(zero, { commitment: "confirmed" }).send({ abortSignal }),
    ]);
    const slots = [permissions.context.slot, pre.context.slot, fee.context.slot];
    const slot = slots.reduce((a, b) => a > b ? a : b);
    requireEvidence(slots.every(value => value >= e.minContextSlot && slot - value <= BigInt(4)) &&
      e.now() < e.expiresAt && permissions.value.length === writable.length && pre.value.length === simulationKeys.length,
    "stale-before-simulation");
    const totalFee = BigInt(e.signatureFee) + plan.priority;
    requireEvidence(fee.value === totalFee && totalFee > zero && residual > zero &&
      (e.outputExists || rent > zero && plan.setupPayer !== null), "unexpected-network-fee");

    const keySet = new Set<string>(keys);
    const writableRows = new Map(writable.map((key, i) => [key, permissions.value[i]]));
    // Writable route state can be arbitrarily large. Decode only the protected
    // accounts here and the fee destination after the simulated trace identifies it.
    const before = new Map<string, ReturnType<typeof snapshot>>(keys.map(key =>
      [key, snapshot(pre.value[simulationKeys.indexOf(key)])]));
    // A wallet signer must not have access to another writable token account
    // it owns, delegates, or can close, even if that account is unchanged in simulation.
    for (const [i, key] of writable.entries()) {
      if (keySet.has(key)) continue;
      const row = permissions.value[i];
      if (!row || !tokenPrograms.some(program => program === row.owner)) continue;
      requireEvidence(!Array.isArray(row.data), "unverified-writable-account-scope");
      const parsed = object(object(row.data).parsed);
      if (parsed.type === "mint") {
        const info = object(parsed.info);
        requireEvidence(!keySet.has(String(info.mintAuthority)) && !keySet.has(String(info.freezeAuthority)),
          "unexpected-writable-accounts");
        continue;
      }
      const info = object(parsed.info);
      requireEvidence(parsed.type === "account" && typeof info.owner === "string" &&
        !keySet.has(String(info.owner)) && !keySet.has(String(info.delegate)) && !keySet.has(String(info.closeAuthority)),
      "unexpected-writable-accounts");
    }
    const startingInput = tokenSnapshot(before.get(input.ata) ?? null, input, taker);
    requireEvidence(startingInput.atoms >= u64(e.inputAtoms), "unexpected-taker-input-balance");
    const startingOutput = before.get(output.ata);
    requireEvidence((startingOutput != null) === e.outputExists, "unexpected-existing-output-ata");
    if (startingOutput) tokenSnapshot(startingOutput, output, taker);
    const userCost = (wire.feePayer === taker ? totalFee : zero) + (plan.setupPayer === taker ? rent : zero);
    for (const signer of wire.signers) {
      const state = before.get(signer);
      requireEvidence(!state || state.program === SYSTEM_PROGRAM_ADDRESS && state.bytes.length === 0, "unexpected-signer-account-state");
      const cost = (signer === wire.feePayer ? totalFee : zero) + (signer === plan.setupPayer ? rent : zero);
      if (signer !== taker) requireEvidence((state?.lamports ?? zero) >= cost + residual, "insufficient-sponsor-balance");
    }
    const available = before.get(taker)?.lamports ?? zero;
    if (userCost > zero && available < userCost + residual) {
      return { status: "requires-funding" as const, slot: String(slot), inputAtomsBefore: String(startingInput.atoms),
        available: String(available), rent: String(rent), residual: String(residual),
        setupPayer: plan.setupPayer };
    }

    phase = "simulation-rpc";
    const sim = await rpc.simulateTransaction(e.encoded as Base64EncodedWireTransaction, {
      encoding: "base64", commitment: "confirmed", sigVerify: wire.occupiedSignatureSlots.every(Boolean), replaceRecentBlockhash: false,
      innerInstructions: true, minContextSlot: slot, accounts: { addresses: simulationKeys, encoding: "base64" },
    }).send({ abortSignal });
    const v = sim.value as Record<string, unknown>;
    requireEvidence(sim.context.slot >= slot && sim.context.slot - slot <= BigInt(4) && e.now() < e.expiresAt &&
      v.replacementBlockhash == null, "stale-or-replaced-simulation");
    if (v.err != null) e.onSimulationError?.(v.err);
    requireEvidence(v.err === null, "managed-simulation-error");
    checkLoadedAddresses(v.loadedAddresses, wire);
    phase = "simulation-effects";
    requireEvidence(rpcInteger(v.fee) === totalFee && rpcInteger(v.unitsConsumed) > zero, "unexpected-network-fee");
    const trace = inspectManagedTrace(v.innerInstructions, plan, {
      taker, input, output, inputAtoms: e.inputAtoms, minimumOutputAtoms: e.minimumOutputAtoms,
      effectiveMinimumOutputAtoms: String(effectiveMinimum), fee: feeAuthorization,
    }, rent, size, true);
    const received = trace.netOutputAtoms;
    if (trace.feeDestination !== null) {
      const routeAccount = wire.instructions[plan.routeIndex].accounts.find(account => account.address === trace.feeDestination);
      requireEvidence(routeAccount?.writable && !routeAccount.signer && !keySet.has(trace.feeDestination),
        "unexpected-managed-fee-account");
      feeAuthorization.destination = trace.feeDestination;
      keys.push(address(trace.feeDestination));
      before.set(trace.feeDestination, snapshot(pre.value[simulationKeys.indexOf(address(trace.feeDestination))]));
      const row = (feeAuthorization.destination === null ? undefined : writableRows.get(address(feeAuthorization.destination))) as
        Record<string, unknown> | null | undefined;
      requireEvidence(row, "unexpected-managed-fee-account");
      requireEvidence(row.owner === output.tokenProgram && !Array.isArray(row.data), "unexpected-managed-fee-account");
      const parsed = object(object(row.data).parsed);
      const info = object(parsed.info);
      requireEvidence(parsed.type === "account" && info.mint === output.mint && typeof info.owner === "string" && info.owner !== taker &&
        info.state === "initialized", "unexpected-managed-fee-account");
    }
    const { accounts, preBalances, postBalances } = v;
    requireEvidence(Array.isArray(accounts) && accounts.length === simulationKeys.length &&
      Array.isArray(preBalances) && preBalances.length === wire.accounts.length &&
      Array.isArray(postBalances) && postBalances.length === wire.accounts.length, "missing-account-snapshots");
    const post = new Map<string, ReturnType<typeof snapshot>>(keys.map(key =>
      [key, snapshot(accounts[simulationKeys.indexOf(key)])]));
    const preRows = tokenRows(v.preTokenBalances, wire.accounts.length);
    const postRows = tokenRows(v.postTokenBalances, wire.accounts.length);
    for (const key of keys) {
      const index = wire.accounts.findIndex(account => account.address === key);
      const preAccount = before.get(key) ?? null;
      const postAccount = post.get(key) ?? null;
      const beforeLamports = preAccount?.lamports ?? zero;
      const afterLamports = postAccount?.lamports ?? zero;
      let delta = zero;
      if (key === wire.feePayer) delta -= totalFee;
      if (key === plan.setupPayer) delta -= rent;
      if (key === output.ata) delta += rent;
      requireEvidence(rpcInteger(preBalances[index]) === beforeLamports && rpcInteger(postBalances[index]) === afterLamports &&
        afterLamports - beforeLamports === delta, "lamport-snapshot-mismatch");
      if (key === feeAuthorization.destination && feeAuthorization.platformRateBps > 0) {
        const preRow = preRows.get(index);
        const postRow = postRows.get(index);
        const feeDelta = (postRow?.atoms ?? zero) - (preRow?.atoms ?? zero);
        requireEvidence(preRow !== undefined && typeof preRow.owner === "string" && postRow?.mint === output.mint &&
          postRow.program === output.tokenProgram && postRow.owner !== taker && preRow.owner === postRow.owner &&
          preRow.mint === postRow.mint && preRow.program === postRow.program &&
          preRow.decimals === BigInt(output.decimals) && preRow.decimals === postRow.decimals &&
          feeDelta === trace.platformFeeAtoms, "unexpected-managed-fee-account");
        const a = tokenSnapshot(preAccount, output, preRow.owner);
        const b = tokenSnapshot(postAccount, output, preRow.owner);
        requireEvidence(a.atoms === preRow.atoms && b.atoms === postRow.atoms &&
          a.bytes.subarray(0, 64).equals(b.bytes.subarray(0, 64)) &&
          a.bytes.subarray(72).equals(b.bytes.subarray(72)), "unexpected-managed-fee-account");
        preRows.delete(index);
        postRows.delete(index);
        continue;
      }
      const leg = key === input.ata ? input : key === output.ata ? output : null;
      if (!leg) {
        requireEvidence(!postAccount || postAccount.program === SYSTEM_PROGRAM_ADDRESS && postAccount.bytes.length === 0,
          "unexpected-signer-account-state");
        continue;
      }
      const a = preAccount && tokenSnapshot(preAccount, leg, taker);
      const b = tokenSnapshot(postAccount, leg, taker);
      const matching = (row: ReturnType<typeof preRows.get>, atoms: bigint) =>
        row?.owner === taker && row.mint === leg.mint && row.program === leg.tokenProgram &&
        row.atoms === atoms && row.decimals === BigInt(leg.decimals);
      requireEvidence((a ? matching(preRows.get(index), a.atoms) : !preRows.has(index)) && matching(postRows.get(index), b.atoms),
        "token-post-snapshot-mismatch");
      requireEvidence(b.atoms - (a?.atoms ?? zero) === (key === input.ata ? -u64(e.inputAtoms) : received),
        "unexpected-managed-swap-effects");
      requireEvidence(a ? a.bytes.subarray(0, 64).equals(b.bytes.subarray(0, 64)) && a.bytes.subarray(72).equals(b.bytes.subarray(72)) :
        b.size === size && b.extensions.toSorted((x, y) => x - y).join(",") === extensions.join(","),
      "unexpected-token-state-change");
      preRows.delete(index);
      postRows.delete(index);
    }
    requireEvidence([...preRows, ...postRows].every(([index, row]) =>
      row.owner !== taker || e.assertionTargets?.has(wire.accounts[index].address)), "unexpected-token-balance-accounts");
    const managed: ManagedEffects = { terms: { taker, input, output, inputAtoms: e.inputAtoms,
      minimumOutputAtoms: e.minimumOutputAtoms, effectiveMinimumOutputAtoms: String(effectiveMinimum), fee: feeAuthorization },
      plan: { routeIndex: plan.routeIndex, setupIndex: plan.setupIndex, setupPayer: plan.setupPayer,
        minimumOutputAtoms: plan.minimumOutputAtoms },
      rentLamports: String(rent), size, feeLamports: String(totalFee) };
    const commitment = managedBalanceEffects(readFinalizedBalanceEffects(v, wire), managed, e.assertionTargets);
    requireEvidence(commitment.outputCreditAtoms === String(received) &&
      commitment.platformFeeAtoms === String(trace.platformFeeAtoms), "unexpected-managed-swap-effects");
    return { status: "verified" as const, slot: String(sim.context.slot), setupPayer: plan.setupPayer,
      effects: { inputAtomsBefore: String(startingInput.atoms), outputCreditAtoms: String(received),
        authorizedMinimumOutputAtoms: String(effectiveMinimum), effectiveMinimumOutputAtoms: String(effectiveMinimum),
        instructionMinimumOutputAtoms: plan.minimumOutputAtoms, providerMinimumOutputAtoms: e.minimumOutputAtoms,
        grossOutputAtoms: String(trace.grossOutputAtoms), platformFeeAtoms: String(trace.platformFeeAtoms),
        feeDestination: trace.feeDestination,
        takerSolLamportsBefore: String(available), ata: { rentLamports: String(rent) },
        balanceEffectCommitment: commitment.commitment, cpiCommitment: cpiCommitment(v.innerInstructions),
        feeLamports: String(totalFee), inputDebitAtoms: e.inputAtoms, managed, nativeOutput: false, temporaryFunding: "0", temporaryRefund: "0" } };
  } catch (error) {
    return { status: "inconclusive" as const, phase,
      reason: error instanceof EvidenceFailure ? error.message : "rpc-or-evidence-unavailable" };
  }
}
