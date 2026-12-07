import { address, blockhash, getAddressEncoder, getProgramDerivedAddress, type createSolanaRpc } from "@solana/kit";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda, getTransferCheckedInstructionDataDecoder,
  getTransferInstructionDataDecoder,
} from "@solana-program/token";
import { SYSTEM_PROGRAM_ADDRESS, getTransferSolInstructionDataDecoder } from "@solana-program/system";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { object, tokenPrograms } from "../xstocks/catalog.mts";
import { clockAddress, readMintAmountEvidence, readMintClock } from "../xstocks/mint-amounts.mts";
import { integer, u64 } from "./amounts.mts";
import { jupiterExpiry, jupiterNetworkCosts, jupiterPayer, jupiterRequestId, normalizeJupiterAmounts, normalizeManagedAmounts, type JupiterQuoteRequest } from "./jupiter-contract.mts";
import { JUPITER_SWAP_PROGRAM, simulateManagedSwap } from "./jupiter-managed-swap.mts";
import { SOL_FEE_MINT } from "./jupiter-economics.mts";
import { simulateInspectedRfq, type SimulationRpc } from "./jupiter-simulation.mts";
import { readReferencedLookupTables } from "./lookup-tables.mts";
import { decodeV0Transaction, resolveV0Transaction, type ResolvedTransaction } from "./wire.mts";

const COMPUTE_KINDS = new Map([[1, "heap-frame"], [2, "compute-limit"], [3, "compute-price"], [4, "loaded-data-limit"]]);
const COMPUTE_PROGRAM = "ComputeBudget111111111111111111111111111111";
const JUPITER_RFQ_PROGRAM = "61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH";
const RFQ_FILL_DISCRIMINATOR = [168, 96, 183, 163, 92, 10, 40, 160];
const JUPITER_GAS_WALLET = "gasTzr94Pmp4Gf8vknQnqxeYxdgwFjbgdJa4msYRpnB";
const network = walletNetworks.mainnet;
class InspectionRejection extends Error {}

// These exact identifiers come from the shared wire, amount and ALT parsers.
const parserFailures = new Set([
  "deactivating-lookup-table", "expired-order", "incomplete-lookup-tables", "invalid-amount",
  "invalid-expiry", "invalid-field", "invalid-minimum-output", "invalid-payer-metadata", "invalid-gasless", "invalid-request-id", "invalid-instruction-index", "invalid-integer", "invalid-lookup-account",
  "invalid-lookup-data", "invalid-lookup-meta", "invalid-lookup-references", "invalid-lookup-table",
  "invalid-signature-slots", "invalid-transaction-accounts", "invalid-transaction-encoding",
  "invalid-transaction-message", "invalid-transaction-signature", "invalid-transaction-size",
  "unexpected-blockhash", "unresolved-lookup-index", "unsupported-router", "unsupported-transaction-version",
]);
export type TradeMint = { mint: string; tokenProgram: string; decimals: number };
type TokenAccount = {
  mint: string; program: string; owner: string; atoms: bigint; decimals: number;
  initialized: boolean; delegated: boolean; unsupportedExtensions: boolean;
};

export async function takerTokenAddress(taker: string, mint: TradeMint) {
  const [ata] = await findAssociatedTokenPda({ owner: address(taker), mint: address(mint.mint), tokenProgram: address(mint.tokenProgram) });
  return ata;
}

export function readOrderTokenAccount(value: unknown): TokenAccount | null {
  if (value === null) return null;
  const account = object(value);
  const data = object(account.data);
  const parsed = object(data.parsed);
  const info = object(parsed.info);
  const program = account.owner;
  if ((program !== tokenPrograms[0] && program !== tokenPrograms[1]) || account.executable !== false ||
      data.program !== (program === tokenPrograms[0] ? "spl-token" : "spl-token-2022") || parsed.type !== "account" ||
      typeof info.mint !== "string" || typeof info.owner !== "string" ||
      (info.state !== "initialized" && info.state !== "frozen")) throw new InspectionRejection("invalid-token-account-evidence");
  const amount = object(info.tokenAmount);
  const extensions = info.extensions === undefined ? [] : info.extensions;
  if (!Array.isArray(extensions) || extensions.length > 32) throw new InspectionRejection("invalid-token-account-evidence");
  const supported = new Set(["immutableOwner", "transferHookAccount", "pausableAccount"]);
  return { mint: address(info.mint), program, owner: address(info.owner), atoms: u64(amount.amount),
    decimals: integer(amount.decimals, 0, 255), initialized: info.state === "initialized",
    delegated: info.delegate != null || info.closeAuthority != null,
    unsupportedExtensions: extensions.some(extension => !supported.has(String(object(extension).extension))) };
}

export { jupiterExpiry as diagnosticOrderExpiry };

function readOrderMetadata(raw: Record<string, unknown>, request: JupiterQuoteRequest, taker: string, managed: boolean) {
  const amounts = managed ? normalizeManagedAmounts(raw) : normalizeJupiterAmounts(raw);
  if (raw.requestId != null) jupiterRequestId(raw.requestId);
  if (raw.taker !== taker || raw.swapMode !== "ExactIn" || amounts.inputMint !== request.inputMint ||
      amounts.outputMint !== request.outputMint || amounts.inputAtoms !== request.inputAtoms ||
      !u64(amounts.minimumOutputAtoms) || raw.errorCode != null || raw.error != null || raw.errorMessage != null) {
    throw new InspectionRejection("order-intent-mismatch");
  }
  if (raw.transactionVersion !== undefined && raw.transactionVersion !== 0) throw new InspectionRejection("unsupported-transaction-version");
  if (raw.referralAccount != null || raw.payer != null || raw.referralFee != null) throw new InspectionRejection("unsupported-integrator-configuration");
  const slippageBps = integer(raw.slippageBps, 0, 10_000);
  if (u64(amounts.minimumOutputAtoms) < u64(amounts.outputAtoms) * BigInt(10_000 - slippageBps) / BigInt(10_000)) {
    throw new InspectionRejection("order-threshold-mismatch");
  }
  const costs = jupiterNetworkCosts(raw);
  if (costs.gasless === null) throw new InspectionRejection("missing-gasless-metadata");
  const feeMint = jupiterPayer(raw.feeMint);
  if (feeMint !== request.inputMint && feeMint !== request.outputMint) throw new InspectionRejection("order-fee-mint-mismatch");
  const feeBps = integer(raw.feeBps, 0, 10_000);
  let platformFeeBps = 0;
  let platformFeeAtoms: string | null = null;
  if (raw.platformFee != null) {
    const platform = object(raw.platformFee);
    if (platform.feeMint !== feeMint) throw new InspectionRejection("order-fee-mint-mismatch");
    platformFeeBps = integer(platform.feeBps, 0, feeBps);
    if (platform.amount != null) platformFeeAtoms = String(u64(platform.amount));
    // The managed validator only admits a platform fee denominated in the
    // output mint, swept from the taker's output account. An input-mint fee is
    // a different structure and must not be inferred from this one.
    if (managed && raw.router !== "jupiterz" && platformFeeBps > 0 && feeMint !== request.outputMint) throw new InspectionRejection("order-fee-mint-mismatch");
  }
  return {
    ...amounts, taker, feeBps, platformFeeBps, platformFeeAtoms, feeMint, slippageBps, gasless: costs.gasless, maker: jupiterPayer(raw.maker),
    signaturePayer: costs.signature.payer, priorityPayer: costs.priority.payer,
    rentPayer: costs.rent.payer,
    signatureFee: costs.signature.lamports, priorityFee: costs.priority.lamports,
    rent: costs.rent.lamports,
    providerExpiresAt: raw.expireAt == null ? null : jupiterExpiry(raw.expireAt, raw.router),
    providerLastValidBlockHeight: raw.lastValidBlockHeight == null ? null : u64(raw.lastValidBlockHeight),
  };
}

type Order = ReturnType<typeof readOrderMetadata>;

export function inspectOrderSigners(wire: ResolvedTransaction, order: Order, managed = false) {
  const takerIndex = wire.signers.indexOf(address(order.taker));
  if (takerIndex < 0) throw new InspectionRejection("missing-taker-slot");
  if (wire.occupiedSignatureSlots[takerIndex]) throw new InspectionRejection("unexpected-existing-taker-signature");
  if (order.signaturePayer !== wire.feePayer || order.gasless !== (wire.feePayer !== order.taker) ||
      (order.priorityPayer !== null && order.priorityPayer !== wire.feePayer) ||
      (order.priorityFee !== null && order.priorityFee > 0 && !order.priorityPayer)) throw new InspectionRejection("fee-payer-mismatch");
  const allowed = new Set<string>([order.taker]);
  let sponsorship;
  if (order.router === "jupiterz") {
    if (!order.maker || order.maker === order.taker || wire.feePayer !== order.maker) throw new InspectionRejection("unsupported-market-maker-payer");
    sponsorship = "market-maker";
    allowed.add(order.maker);
  } else if (wire.feePayer === JUPITER_GAS_WALLET && (managed || order.router === "metis") && order.maker === null) {
    sponsorship = "jupiter-automatic";
    allowed.add(JUPITER_GAS_WALLET);
  } else if (wire.feePayer === order.taker && order.maker === null) {
    sponsorship = "taker";
  } else throw new InspectionRejection("unsupported-sponsorship");
  if (order.rentPayer === JUPITER_GAS_WALLET && sponsorship === "market-maker") allowed.add(JUPITER_GAS_WALLET);
  if ((order.rentPayer !== null && !allowed.has(order.rentPayer)) ||
      (order.rent !== null && order.rent > 0 && (!order.rentPayer || !wire.signers.some(signer => signer === order.rentPayer))) ||
      wire.signers.some(signer => !allowed.has(signer))) throw new InspectionRejection("unsupported-additional-signer-or-rent-payer");
  return { sponsorship, takerIndex, signers: wire.signers.map((signer, index) => ({
    address: signer, present: wire.occupiedSignatureSlots[index], role: signer === order.taker ? "taker" :
      signer === order.maker ? "market-maker" : "jupiter-gas",
  })) };
}

type Instruction = ResolvedTransaction["instructions"][number];

function instructionKind({ program, accounts, data }: Instruction) {
  const bytes = Uint8Array.from(data ?? []);
  if (program === COMPUTE_PROGRAM && accounts.length === 0) {
    if (bytes.length === (bytes[0] === 3 ? 9 : 5) && COMPUTE_KINDS.has(bytes[0])) return COMPUTE_KINDS.get(bytes[0])!;
  }
  if (program === ASSOCIATED_TOKEN_PROGRAM_ADDRESS && (bytes.length === 0 || bytes.length === 1 && bytes[0] <= 1)) return "create-ata";
  if (program === SYSTEM_PROGRAM_ADDRESS && bytes.length === 12 &&
      new DataView(bytes.buffer).getUint32(0, true) === 2) return "sol-transfer";
  if (program === tokenPrograms[0] || program === tokenPrograms[1]) {
    if (bytes[0] === 3 && bytes.length === 9) return "token-transfer";
    if (bytes[0] === 12 && bytes.length === 10) return "token-transfer-checked";
    if ([4, 5, 6, 9, 10, 11, 13].includes(bytes[0])) return "token-authority-change";
  }
  if (program === JUPITER_RFQ_PROGRAM && (bytes.length === 32 || bytes.length === 37) &&
      RFQ_FILL_DISCRIMINATOR.every((value, index) => bytes[index] === value)) return "jupiter-rfq-fill";
  if (program === JUPITER_SWAP_PROGRAM) return "jupiter-swap-cpi-unverified";
  return "unsupported";
}

function describeInstruction(ix: Instruction) {
  const kind = instructionKind(ix);
  const bytes = Uint8Array.from(ix.data ?? []);
  const summary = { program: ix.program, kind };
  if (ix.program === COMPUTE_PROGRAM && kind !== "unsupported") {
    const decoded = new DataView(bytes.buffer);
    return { ...summary, value: String(kind === "compute-price" ? decoded.getBigUint64(1, true) : decoded.getUint32(1, true)) };
  }
  if (kind === "token-transfer" || kind === "token-transfer-checked") {
    const amount = kind === "token-transfer" ? getTransferInstructionDataDecoder().decode(bytes).amount :
      getTransferCheckedInstructionDataDecoder().decode(bytes).amount;
    return { ...summary, atoms: String(amount) };
  }
  if (kind === "jupiter-rfq-fill") return { ...summary, ...decodeRfqFill(bytes) };
  if (kind === "token-authority-change") return { ...summary, opcode: bytes[0] };
  if (kind === "sol-transfer") return { ...summary, lamports: String(getTransferSolInstructionDataDecoder().decode(bytes).amount) };
  return summary;
}

// Jupiter Order Engine fill IDL. The optional five bytes are off-chain metadata.
function decodeRfqFill(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    inputAtoms: String(data.getBigUint64(8, true)), outputAtoms: String(data.getBigUint64(16, true)),
    expiryUnixSeconds: String(data.getBigInt64(24, true)),
    feeBps: bytes.length === 37 ? data.getUint16(32, true) : null,
    flags: bytes.length === 37 ? data.getUint8(34) : null,
    integratorFeeBps: bytes.length === 37 ? data.getUint16(35, true) : null,
  };
}

type TokenEvidence = ReadonlyMap<string, TokenAccount | null>;
type TradeLeg = TradeMint & { ata: string; makerAta?: string };

function checkTakerAccount(evidence: TokenEvidence, leg: TradeLeg, taker: string) {
  if (!evidence.has(leg.ata)) throw new InspectionRejection("missing-token-account-evidence");
  const account = evidence.get(leg.ata);
  if (account && (account.mint !== leg.mint || account.program !== leg.tokenProgram || account.owner !== taker ||
      account.decimals !== leg.decimals || !account.initialized || account.delegated)) throw new InspectionRejection("unexpected-taker-token-account");
  return account;
}

export function inspectOrderInstructions(wire: ResolvedTransaction, order: Order, input: TradeLeg, output: TradeLeg, evidence: TokenEvidence, nativeOutput?: { temporary: string }) {
  const inputAccount = checkTakerAccount(evidence, input, order.taker);
  const outputAccount = nativeOutput ? null : checkTakerAccount(evidence, output, order.taker);
  const findings: string[] = [];
  const unsupported: string[] = [];
  const instructions = wire.instructions.map(describeInstruction);
  if (inputAccount?.unsupportedExtensions || outputAccount?.unsupportedExtensions) unsupported.push("unsupported-taker-account-extension");
  if (!inputAccount || inputAccount.atoms < u64(order.inputAtoms)) findings.push("insufficient-input-account-evidence");
  const keys = new Map(wire.accounts.map(account => [String(account.address), account]));
  if (!keys.get(input.ata)?.writable || !(nativeOutput ? keys.get(order.taker) : keys.get(output.ata))?.writable) unsupported.push("expected-taker-atas-not-writable");
  let outputAtaCreated = false;
  let spent = BigInt(0);
  let received = BigInt(0);
  let routeSeen = false;
  let rfqSeen = false;
  const compute = new Map<string, bigint>();

  for (const [index, instruction] of wire.instructions.entries()) {
    const { kind } = instructions[index];
    const { accounts, data, program } = instruction;
    const bytes = Uint8Array.from(data ?? []);
    if (kind === "create-ata") {
      if (nativeOutput || routeSeen || outputAtaCreated || (outputAccount && bytes[0] !== 1) || accounts.length !== 6 || !accounts[0].signer || !accounts[0].writable ||
          accounts[0].address !== (order.rentPayer ?? wire.feePayer) ||
          accounts[1].address !== output.ata || !accounts[1].writable || accounts[2].address !== order.taker ||
          accounts[3].address !== output.mint || accounts[4].address !== SYSTEM_PROGRAM_ADDRESS ||
          accounts[5].address !== output.tokenProgram) throw new InspectionRejection("unexpected-ata-create");
      outputAtaCreated = true;
    } else if (kind === "token-transfer" || kind === "token-transfer-checked") {
      const checked = kind === "token-transfer-checked";
      const [source, mintOrDestination, destinationOrAuthority, checkedAuthority] = accounts;
      const destination = checked ? destinationOrAuthority : mintOrDestination;
      const authority = checked ? checkedAuthority : destinationOrAuthority;
      if (accounts.length !== (checked ? 4 : 3) || !source?.writable || !destination?.writable ||
          !authority?.signer || source.address === destination.address) throw new InspectionRejection("unexpected-transfer-shape");
      const outgoing = source.address === input.ata && destination.address !== output.ata;
      const incoming = destination.address === output.ata && source.address !== input.ata;
      const leg = outgoing ? input : output;
      const counterparty = evidence.get(outgoing ? destination.address : source.address);
      const decoded = checked ? getTransferCheckedInstructionDataDecoder().decode(bytes) : null;
      const amount = decoded?.amount ?? getTransferInstructionDataDecoder().decode(bytes).amount;
      if ((!outgoing && !incoming) || !counterparty || counterparty.mint !== leg.mint || counterparty.program !== program ||
          counterparty.owner === order.taker || counterparty.decimals !== leg.decimals ||
          !counterparty.initialized || counterparty.delegated || counterparty.unsupportedExtensions ||
          leg.tokenProgram !== program || (program === tokenPrograms[1] && !checked) ||
          (decoded && (mintOrDestination.address !== leg.mint || decoded.decimals !== leg.decimals)) ||
          authority.address !== (outgoing ? order.taker : counterparty.owner) || amount === BigInt(0) ||
          (incoming && !outputAccount && !outputAtaCreated)) throw new InspectionRejection("unexpected-token-transfer");
      if (outgoing) spent += amount;
      else received += amount;
      if (spent > u64(order.inputAtoms) || received > u64(order.outputAtoms)) throw new InspectionRejection("unexpected-token-amount");
    } else if (kind === "jupiter-rfq-fill") {
      if (routeSeen || order.router !== "jupiterz" || !order.maker || !input.makerAta || !output.makerAta) {
        throw new InspectionRejection("unexpected-rfq-fill");
      }
      const unwrap = nativeOutput && accounts.length === 12;
      const expected = [order.taker, order.maker, input.ata, input.makerAta,
        nativeOutput ? JUPITER_RFQ_PROGRAM : output.ata, nativeOutput && !unwrap ? JUPITER_RFQ_PROGRAM : output.makerAta,
        input.mint, input.tokenProgram, output.mint, output.tokenProgram, SYSTEM_PROGRAM_ADDRESS,
        ...(unwrap ? [nativeOutput.temporary] : [])];
      if (accounts.length !== expected.length || accounts.some((account, i) => account.address !== expected[i]) ||
          accounts.some((account, i) => account.writable !== (i < 4 || i === 4 && !nativeOutput ||
            i === 5 && (!nativeOutput || !!unwrap) || i === 11) || account.signer !== (i < 2))) {
        throw new InspectionRejection("unexpected-rfq-accounts");
      }
      const fill = decodeRfqFill(bytes);
      if (order.providerExpiresAt === null) throw new InspectionRejection("missing-provider-expiry");
      if (fill.inputAtoms !== order.inputAtoms || fill.outputAtoms !== order.outputAtoms ||
          BigInt(fill.expiryUnixSeconds) * BigInt(1000) !== BigInt(order.providerExpiresAt) ||
          (fill.flags !== null && (fill.flags & ~2) !== 0) || (fill.integratorFeeBps !== null && fill.integratorFeeBps !== 0)) {
        throw new InspectionRejection("unexpected-rfq-fill-terms");
      }
      const makerInput = checkTakerAccount(evidence, { ...input, ata: input.makerAta }, order.maker);
      const makerOutput = !nativeOutput || unwrap ? checkTakerAccount(evidence, { ...output, ata: output.makerAta }, order.maker) : null;
      if (!makerInput || ((!nativeOutput || unwrap) && (!makerOutput || makerOutput.atoms < u64(order.outputAtoms)))) {
        findings.push("incomplete-maker-account-evidence");
      }
      if (makerInput?.unsupportedExtensions || makerOutput?.unsupportedExtensions) unsupported.push("unsupported-maker-account-extension");
      if (fill.feeBps !== null && fill.feeBps !== order.feeBps) findings.push("rfq-trailing-fee-rate-differs");
      routeSeen = true;
      rfqSeen = true;
      findings.push("unverified-rfq-cpi-and-economic-effects");
    } else if (kind === "jupiter-swap-cpi-unverified") {
      if (order.router !== "metis") unsupported.push("unverified-router-program");
      routeSeen = true;
      findings.push("unverified-swap-data-and-cpi");
    } else if (kind === "sol-transfer") {
      throw new InspectionRejection("unexpected-native-sol-transfer");
    } else if (kind === "token-authority-change") {
      throw new InspectionRejection("unexpected-token-authority-change");
    } else if (program === COMPUTE_PROGRAM && kind !== "unsupported") {
      if (compute.has(kind)) throw new InspectionRejection("duplicate-compute-budget-instruction");
      const value = new DataView(bytes.buffer);
      compute.set(kind, kind === "compute-price" ? value.getBigUint64(1, true) : BigInt(value.getUint32(1, true)));
    } else unsupported.push("unsupported-program-or-instruction");
  }
  if (rfqSeen && (spent !== BigInt(0) || received !== BigInt(0))) throw new InspectionRejection("unexpected-transfer-alongside-rfq");
  const limit = compute.get("compute-limit");
  const price = compute.get("compute-price");
  if (limit !== undefined && (limit <= BigInt(0) || limit > BigInt(1_400_000))) throw new InspectionRejection("unsupported-compute-limit");
  if (limit !== undefined && price !== undefined && order.priorityFee !== null) {
    const expected = (limit * price + BigInt(999_999)) / BigInt(1_000_000);
    if (expected !== BigInt(order.priorityFee)) throw new InspectionRejection("fee-compute-price-mismatch");
  } else findings.push("priority-fee-not-independently-derived");
  if (!nativeOutput && !outputAccount && !outputAtaCreated) findings.push("output-account-creation-unverified");
  if (!routeSeen) findings.push("complete-route-effects-unverified");
  return { instructions, findings: [...new Set(findings)], unsupported: [...new Set(unsupported)] };
}

export function validateOrderLifetime(order: Order, observedAt: number, now: number, hashValid: boolean, height: bigint) {
  if (now < observedAt || now - observedAt >= 30_000) throw new InspectionRejection("stale-order-observation");
  if (order.providerExpiresAt !== null && order.providerExpiresAt <= now) throw new InspectionRejection("expired-provider-order");
  if (hashValid !== true || typeof height !== "bigint" || height < BigInt(0) ||
      (order.providerLastValidBlockHeight !== null && height > order.providerLastValidBlockHeight)) {
    throw new InspectionRejection("expired-order-blockhash");
  }
}

export function inspectMintAtSlot(value: unknown, mint: TradeMint, clock: ReturnType<typeof readMintClock>) {
  const evidence = readMintAmountEvidence(value, { ...mint, cluster: network.cluster }, clock);
  const info = object(object(object(object(value).data).parsed).info);
  const extensions = (info.extensions ?? []) as unknown[];
  const states = new Map(extensions.map(item => {
    const { extension, state } = object(item);
    return [extension, object(state)] as const;
  }));
  const mintFlags = {
    mint: mint.mint,
    tokenProgram: mint.tokenProgram,
    multiplier: evidence.multiplier,
    permanentDelegate: states.has("permanentDelegate"),
    freezeAuthority: info.freezeAuthority != null,
    paused: states.get("pausableConfig")?.paused === true,
    defaultFrozen: states.get("defaultAccountState")?.accountState === "frozen",
    activeTransferHook: states.get("transferHook")?.programId != null,
  };
  if (mintFlags.paused || mintFlags.defaultFrozen || mintFlags.activeTransferHook) throw new InspectionRejection("unsupported-mint-transfer-state");
  return { evidence, mintFlags, accountExtensions: [
    ...(states.has("transferHook") ? [15] : []),
    ...(states.has("pausableConfig") ? [27] : []),
  ] };
}

export async function inspectJupiterDiagnosticOrder({
  rpc, raw, request, taker, input, output, observedAt, now = Date.now, simulationRpc, managedRpc, planning = false, requestSignal,
}: {
  rpc: Pick<ReturnType<typeof createSolanaRpc>, "getGenesisHash" | "getMultipleAccounts" | "isBlockhashValid" | "getEpochInfo">;
  raw: Record<string, unknown>; request: JupiterQuoteRequest; taker: string; input: TradeMint; output: TradeMint;
  observedAt: number; now?: () => number; simulationRpc?: SimulationRpc; managedRpc?: Parameters<typeof simulateManagedSwap>[0]; planning?: boolean; requestSignal?: AbortSignal;
}) {
  if (raw.transaction == null || raw.transaction === "") return { status: "missing-transaction", eligibleForExecution: false } as const;
  let phase = "wire-decoding";
  try {
    if (typeof raw.transaction !== "string") throw new InspectionRejection("invalid-order-transaction");
    const decoded = decodeV0Transaction(raw.transaction);
    const abortSignal = requestSignal ? AbortSignal.any([requestSignal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000);
    phase = "mainnet-genesis";
    await assertRpcNetwork(rpc, network, abortSignal);
    phase = "lookup-resolution";
    const lookups = await readReferencedLookupTables(rpc, decoded, abortSignal);
    phase = "wire-resolution";
    const wire = await resolveV0Transaction(decoded, lookups.tables);
    const wireSummary = { version: wire.version, feePayer: wire.feePayer, lookupTableCount: wire.lookupTableAddresses.length,
      lookupSlot: lookups.slot?.toString() ?? null, accountCount: wire.accounts.length,
      messageCommitment: wire.messageCommitment, instructions: wire.instructions.map(describeInstruction),
      signatureSlots: wire.signers.map((signer, index) => ({ signer, present: wire.occupiedSignatureSlots[index] })) };
    try {
      phase = "order-metadata";
      if (input.mint !== request.inputMint || output.mint !== request.outputMint) throw new InspectionRejection("order-intent-mismatch");
      const order = readOrderMetadata(raw, request, address(taker), managedRpc !== undefined);
      phase = "signer-policy";
      const signers = inspectOrderSigners(wire, order, managedRpc !== undefined);
      const [inputAta, outputAta] = await Promise.all([takerTokenAddress(taker, input), takerTokenAddress(taker, output)]);
      const nativeOutput = planning && input.mint === network.usdcMint && output.mint === SOL_FEE_MINT &&
        output.tokenProgram === tokenPrograms[0] && output.decimals === 9 && order.maker
        ? { temporary: (await getProgramDerivedAddress({
          programAddress: address(JUPITER_RFQ_PROGRAM),
          seeds: ["temporary-wsol-token-account", getAddressEncoder().encode(address(order.maker))],
        }))[0] } : undefined;
      const tokenAddresses = new Set([inputAta, outputAta]);
      let inputLeg: TradeLeg = { ...input, ata: inputAta };
      let outputLeg: TradeLeg = { ...output, ata: outputAta };
      if (order.maker && wire.instructions.some(ix => instructionKind(ix) === "jupiter-rfq-fill")) {
        const [makerInput, makerOutput] = await Promise.all([takerTokenAddress(order.maker, input), takerTokenAddress(order.maker, output)]);
        inputLeg = { ...inputLeg, makerAta: makerInput };
        outputLeg = { ...outputLeg, makerAta: makerOutput };
        tokenAddresses.add(makerInput);
        tokenAddresses.add(makerOutput);
      }
      for (const ix of wire.instructions) {
        const kind = instructionKind(ix);
        if (kind === "token-transfer" || kind === "token-transfer-checked") {
          const source = ix.accounts[0]?.address;
          const destination = ix.accounts[kind === "token-transfer" ? 1 : 2]?.address;
          if (source) tokenAddresses.add(address(source));
          if (destination) tokenAddresses.add(address(destination));
        }
      }
      phase = "token-account-evidence";
      const keys = [...tokenAddresses];
      if (keys.length > 32) throw new InspectionRejection("too-many-token-accounts");
      const accounts = await rpc.getMultipleAccounts([...keys, address(input.mint), address(output.mint), address(clockAddress)], {
        commitment: "confirmed", encoding: "jsonParsed", minContextSlot: lookups.slot,
      }).send({ abortSignal });
      if (accounts.value.length !== keys.length + 3) throw new InspectionRejection("incomplete-token-accounts");
      phase = "mint-evidence";
      const mintClock = readMintClock(accounts.value[keys.length + 2], accounts.context.slot, now());
      const mintEvidence = [inspectMintAtSlot(accounts.value[keys.length], input, mintClock),
        inspectMintAtSlot(accounts.value[keys.length + 1], output, mintClock)];
      phase = "token-account-evidence";
      const tokenEvidence = new Map(keys.map((key, i) => [key, readOrderTokenAccount(accounts.value[i])]));

      phase = "blockhash-and-order-lifetime";
      const validity = await rpc.isBlockhashValid(blockhash(wire.recentBlockhash), {
        commitment: "confirmed", minContextSlot: accounts.context.slot,
      }).send({ abortSignal });
      const epoch = await rpc.getEpochInfo({ commitment: "confirmed", minContextSlot: validity.context.slot }).send({ abortSignal });
      const checkedAt = now();
      validateOrderLifetime(order, observedAt, checkedAt, validity.value, epoch.blockHeight);
      const mintEvidenceValidUntil = Math.min(...mintEvidence.map(mint => mint.evidence.validUntil));
      if (checkedAt >= mintEvidenceValidUntil) throw new InspectionRejection("stale-mint-evidence");
      const envelope = { ...wireSummary, ...signers, tokenAccountSlot: String(accounts.context.slot), mintEvidenceValidUntil,
        mints: mintEvidence.map(mint => mint.mintFlags), blockhashSlot: String(validity.context.slot),
        blockHeight: String(epoch.blockHeight), providerExpiresAt: order.providerExpiresAt,
        providerLastValidBlockHeight: order.providerLastValidBlockHeight?.toString() ?? null, eligibleForExecution: false } as const;
      phase = "instruction-policy";
      if (managedRpc && order.router !== "jupiterz") {
        if (output.mint === SOL_FEE_MINT) throw new InspectionRejection("unverified-managed-native-output");
        const source = checkTakerAccount(tokenEvidence, inputLeg, taker);
        const destination = checkTakerAccount(tokenEvidence, outputLeg, taker);
        if (source?.unsupportedExtensions || destination?.unsupportedExtensions) throw new InspectionRejection("unsupported-taker-account-extension");
        if (order.signatureFee === null || order.priorityFee === null || order.rent === null) {
          throw new InspectionRejection("profile-missing-fee-metadata");
        }
        if (order.providerLastValidBlockHeight === null) throw new InspectionRejection("missing-managed-blockheight");
        const managedSimulation = await simulateManagedSwap(managedRpc, { ...order,
          signatureFee: order.signatureFee, priorityFee: order.priorityFee, encoded: raw.transaction, wire,
          input: inputLeg, output: outputLeg, outputExists: !!destination, now, requestSignal: abortSignal,
          minContextSlot: validity.context.slot, expiresAt: Math.min(observedAt + 30_000, order.providerExpiresAt ?? Infinity, mintEvidenceValidUntil),
          outputAccountExtensions: mintEvidence[1].accountExtensions });
        return { status: "inconclusive", ...envelope, managedSimulation, lookupTables: [...lookups.tables],
          loadedAddresses: wire.loadedAddresses, simulation: undefined } as const;
      }
      const details = inspectOrderInstructions(wire, order, inputLeg, outputLeg, tokenEvidence, nativeOutput);
      const createsOutput = !nativeOutput && !tokenEvidence.get(outputAta);
      const ataCount = details.instructions.filter(ix => ix.kind === "create-ata").length;
      const reviewedPair = (input.mint === network.usdcMint && output.tokenProgram === tokenPrograms[1]) ||
        (output.mint === network.usdcMint && input.tokenProgram === tokenPrograms[1]);
      function unsupportedSimulationProfile() {
        if (order.router !== "jupiterz" || signers.sponsorship !== "market-maker") return "profile-router-or-sponsor";
        if (!reviewedPair && !nativeOutput && !planning) return "profile-token-pair";
        if (wire.lookupTableAddresses.length) return "profile-lookup-tables";
        const finding = details.unsupported[0] ?? details.findings.find(code => code !== "unverified-rfq-cpi-and-economic-effects");
        if (finding) return finding;
        if (details.findings.length !== 1 ||
            details.findings[0] !== "unverified-rfq-cpi-and-economic-effects" ||
            details.instructions.filter(ix => ix.kind === "jupiter-rfq-fill").length !== 1 ||
            details.instructions.some(ix => !["compute-price", "compute-limit", "create-ata", "jupiter-rfq-fill"].includes(ix.kind))) {
          return "profile-instructions";
        }
        if (!order.maker || !inputLeg.makerAta || !outputLeg.makerAta) return "profile-maker-token-accounts";
        if (order.signatureFee === null || order.priorityFee === null || order.rent === null) return "profile-missing-fee-metadata";
        if (wire.occupiedSignatureSlots[0] || wire.occupiedSignatureSlots[signers.takerIndex] ||
            planning && wire.occupiedSignatureSlots.some(Boolean)) return "profile-occupied-signature-slot";
        if (createsOutput && order.rentPayer === taker && !planning) return "profile-taker-rent-payer";
        const takerRent = planning && order.rentPayer === taker;
        if (createsOutput ? order.rentPayer !== JUPITER_GAS_WALLET && !takerRent : order.rent !== 0) return "profile-rent-sponsor";
        if (createsOutput && !takerRent
          ? wire.signers.length !== 3 || wire.signers[1] !== JUPITER_GAS_WALLET || signers.takerIndex !== 2
          : wire.signers.length !== 2 || signers.takerIndex !== 1) return "profile-signer-layout";
        if (ataCount !== (createsOutput ? 1 : 0)) return "profile-ata-layout";
        return null;
      }
      const profileReason = unsupportedSimulationProfile();
      const simulation = simulationRpc && (!profileReason && inputLeg.makerAta && outputLeg.makerAta
        ? await simulateInspectedRfq(simulationRpc, {
          createsOutput, planning,
          nativeOutput: nativeOutput ? { temporary: wire.instructions.some(ix => ix.accounts.length === 12 && ix.program === JUPITER_RFQ_PROGRAM)
            ? nativeOutput.temporary : null } : undefined,
          encoded: raw.transaction, wire, taker, maker: order.maker!, rentPayer: order.rentPayer ?? wire.feePayer,
          input: { ...inputLeg, makerAta: inputLeg.makerAta }, output: { ...outputLeg, makerAta: outputLeg.makerAta },
          inputAtoms: order.inputAtoms, outputAtoms: order.outputAtoms, minimumOutputAtoms: order.minimumOutputAtoms,
          feeLamports: BigInt(order.signatureFee!) + BigInt(order.priorityFee!), rentLamports: order.rent,
          minContextSlot: validity.context.slot, expiresAt: Math.min(observedAt + 30_000, order.providerExpiresAt!, mintEvidenceValidUntil),
          outputMintEvidence: mintEvidence[1].evidence, outputAccountExtensions: mintEvidence[1].accountExtensions, now, requestSignal: abortSignal,
        }) : { status: "not-attempted", reason: "unreviewed-simulation-profile", profileReason, eligibleForExecution: false });
      return { status: details.unsupported.length ? "unsupported" : "inconclusive", ...envelope, ...details,
        ...(simulationRpc ? { simulation } : {}) } as const;
    } catch (error) {
      return { ...inspectionFailure(phase, error), ...wireSummary };
    }
  } catch (error) {
    return inspectionFailure(phase, error);
  }
}

function inspectionFailure(phase: string, error: unknown) {
  // Only locally chosen error identifiers leave this module. RPC errors can
  // contain request details and must never enter diagnostic logs.
  const message = error instanceof Error ? error.message : "";
  const reason = error instanceof InspectionRejection || parserFailures.has(message) ? message : "inspection-evidence-unavailable";
  return { status: reason.startsWith("unsupported-") ? "unsupported" : reason === "inspection-evidence-unavailable" ? "inconclusive" : "rejected",
    phase, reason, eligibleForExecution: false } as const;
}
