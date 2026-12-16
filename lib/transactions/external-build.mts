import { recordSimulationError, type ExternalCheck } from "./external-diagnostics.mts";
import {
  AccountRole, address, appendTransactionMessageInstructions, blockhash, compileTransaction,
  compressTransactionMessageUsingAddressLookupTables, createTransactionMessage, getBase58Decoder,
  getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  type createSolanaRpc, type Instruction,
} from "@solana/kit";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { walletNetworks } from "../portfolio/networks.mts";
import { object } from "../xstocks/catalog.mts";
import { clockAddress, decimalAmount, mintQuantityRatio, readMintClock } from "../xstocks/mint-amounts.mts";
import { integer, u64 } from "./amounts.mts";
import { readonlyAssertionTargets } from "./external-signature.mts";
import { slippageFloor } from "./jupiter-contract.mts";
import { JUPITER_SWAP_PROGRAM, simulateManagedSwap } from "./jupiter-managed-swap.mts";
import { inspectMintAtSlot, takerTokenAddress } from "./jupiter-order-inspection.mts";
import { requireEvidence, rpcInteger } from "./jupiter-simulation.mts";
import { readReferencedLookupTables } from "./lookup-tables.mts";
import { decodeV0Transaction, resolveV0Transaction, type ResolvedTransaction } from "./wire.mts";

type Rpc = ReturnType<typeof createSolanaRpc>;
type Intent = {
  id: string; wallet: string; inputMint: string; outputMint: string; inputAtoms: string; slippageBps?: number;
  signal?: AbortSignal; quantityScale: { numerator: string; denominator: string };
};
const compute = address("ComputeBudget111111111111111111111111111111");
const maximumUnits = 1_400_000;
// Finalized #266 Lighthouse bundles consumed 7,789 and 9,562 CU outside the Jupiter estimate.
const walletUnits = 10_000;
const network = walletNetworks.mainnet;
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: network.usdcDecimals };

export class ExternalFundingRequired extends Error {}

function instruction(value: unknown): Instruction {
  const ix = object(value);
  requireEvidence(typeof ix.programId === "string" && Array.isArray(ix.accounts) && typeof ix.data === "string", "invalid-instruction");
  const data = Buffer.from(ix.data, "base64");
  requireEvidence(data.toString("base64") === ix.data, "invalid-instruction-data");
  return {
    programAddress: address(ix.programId), data,
    accounts: ix.accounts.map(value => {
      const { pubkey, isSigner, isWritable } = object(value);
      requireEvidence(typeof pubkey === "string" && typeof isSigner === "boolean" && typeof isWritable === "boolean", "invalid-account");
      const role = isSigner ? (isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER)
        : (isWritable ? AccountRole.WRITABLE : AccountRole.READONLY);
      return { address: address(pubkey), role };
    }),
  };
}

async function swapState(rpc: Rpc, intent: Intent) {
  const buy = intent.inputMint === usdc.mint;
  const stock = verifiedAssets.find(item => item.mint === (buy ? intent.outputMint : intent.inputMint));
  requireEvidence(stock && (buy || intent.outputMint === usdc.mint), "unexpected-swap-pair");
  const [input, output] = await Promise.all((buy ? [usdc, stock] : [stock, usdc]).map(async leg => ({
    mint: leg.mint, tokenProgram: leg.tokenProgram, decimals: leg.decimals, ata: await takerTokenAddress(intent.wallet, leg),
  })));
  const abortSignal = intent.signal ?? AbortSignal.timeout(8000);
  const state = await rpc.getMultipleAccounts([output.ata, address(stock.mint), address(clockAddress)],
    { commitment: "confirmed", encoding: "jsonParsed" }).send({ abortSignal });
  const mint = inspectMintAtSlot(state.value[1], stock, readMintClock(state.value[2], state.context.slot, Date.now()));
  const scale = mintQuantityRatio("1", mint.evidence, Date.now());
  requireEvidence(scale.numerator * BigInt(intent.quantityScale.denominator) ===
    scale.denominator * BigInt(intent.quantityScale.numerator), "changed-mint-multiplier");

  return { input, output, outputExists: state.value[0] != null, outputAccountExtensions: buy ? mint.accountExtensions : [],
    minContextSlot: state.context.slot, expiresAt: mint.evidence.validUntil, requestSignal: abortSignal };
}

async function simulate(rpc: Rpc, encoded: string, wire: ResolvedTransaction, intent: Intent,
  outputAtoms: string, minimumOutputAtoms: string, slippageBps: number, priorityFee: number,
  state: Awaited<ReturnType<typeof swapState>>, check: ExternalCheck, assertionTargets?: ReadonlySet<string>) {
  // Reuse the ExactIn instruction, CPI, writable authority and balance checks. RPC checks
  // the complete message including any previously verified trailing wallet assertions.
  const result = await simulateManagedSwap(rpc, {
    ...state, wire, encoded, taker: intent.wallet, inputAtoms: intent.inputAtoms, outputAtoms,
    minimumOutputAtoms, slippageBps, feeBps: 0, signatureFee: 5000, priorityFee, rentPayer: intent.wallet,
    now: Date.now, assertionTargets, onSimulationError: error => recordSimulationError(check, error),
  });
  if (result.status === "requires-funding") {
    check.reason = "requires-funding";
    const fee = BigInt(5000 + priorityFee);
    const needed = fee + u64(result.rent) + u64(result.residual);
    throw new ExternalFundingRequired(`Add SOL to this wallet. You need ${decimalAmount(needed, 9)} SOL including ` +
      `${decimalAmount(fee, 9)} for network fees, ${decimalAmount(u64(result.rent), 9)} for account rent and ` +
      `${decimalAmount(u64(result.residual), 9)} to keep the wallet rent-exempt. Then review again.`);
  }
  if (result.status === "inconclusive") {
    check.phase = result.phase;
    check.reason = result.reason;
  }
  requireEvidence(result.status === "verified", "swap-simulation-unverified");
  return result.effects.managed;
}

export async function buildExternalOrder(raw: Record<string, unknown>, intent: Intent, rpc: Rpc,
  check: ExternalCheck = { stage: "build-response" }) {
  const slippageBps = integer(raw.slippageBps, 0, 9999);
  const outputAtoms = String(u64(raw.outAmount));
  const threshold = u64(raw.otherAmountThreshold);
  // /build can round the threshold up by a fractional atom. Display only the
  // lower bound independently enforceable from the swap instruction.
  const floor = slippageFloor(u64(outputAtoms), slippageBps);
  requireEvidence(raw.inputMint === intent.inputMint && raw.outputMint === intent.outputMint &&
    raw.inAmount === intent.inputAtoms && raw.swapMode === "ExactIn" && floor > BigInt(0) &&
    threshold >= floor && threshold <= u64(outputAtoms) - u64(outputAtoms) * BigInt(slippageBps) / BigInt(10_000) &&
    (intent.slippageBps === undefined || intent.slippageBps === slippageBps) &&
    (raw.transactionVersion ?? 0) === 0 && raw.platformFee == null && raw.tipInstruction == null &&
    Array.isArray(raw.setupInstructions) && raw.setupInstructions.length <= 1 &&
    Array.isArray(raw.otherInstructions) && !raw.otherInstructions.length && raw.cleanupInstruction == null &&
    Array.isArray(raw.computeBudgetInstructions) && raw.computeBudgetInstructions.length === 1, "unexpected-build-response");
  const price = instruction(raw.computeBudgetInstructions[0]);
  requireEvidence(price.programAddress === compute && !price.accounts?.length && price.data?.length === 9 &&
    price.data[0] === 3, "unexpected-compute-price");
  const swap = instruction(raw.swapInstruction);
  requireEvidence(swap.programAddress === JUPITER_SWAP_PROGRAM, "unexpected-swap-program");
  const abortSignal = intent.signal ? AbortSignal.any([intent.signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
  check.stage = "construction";
  const state = await swapState(rpc, { ...intent, signal: abortSignal });
  check.stage = "build-response";
  const instructions = [swap];
  if (raw.setupInstructions.length) {
    const setup = instruction(raw.setupInstructions[0]);
    requireEvidence(setup.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS &&
      setup.data?.length === 1 && setup.data[0] === 1 && setup.accounts?.[1]?.address === state.output.ata,
    "unexpected-build-setup");
    // Bind rent before consent. Omit redundant setup. For a missing ATA,
    // SPL's empty-data Create fails if the account appears before execution.
    // Full payer, mint, owner and program checks run on the compiled packet.
    if (!state.outputExists) instructions.unshift({ ...setup, data: new Uint8Array() });
  }
  const alts = Object.fromEntries(Object.entries(object(raw.addressesByLookupTableAddress ?? {})).map(([key, list]) => {
    requireEvidence(Array.isArray(list) && list.length <= 256, "invalid-build-lookup");
    return [address(key), list.map(item => address(item))];
  }));
  const meta = object(raw.blockhashWithMetadata);
  requireEvidence(Array.isArray(meta.blockhash) && meta.blockhash.length === 32, "invalid-blockhash");
  const providerLifetime = {
    blockhash: blockhash(getBase58Decoder().decode(Uint8Array.from(meta.blockhash.map(byte => integer(byte, 0, 255))))),
    lastValidBlockHeight: BigInt(integer(meta.lastValidBlockHeight, 1)),
  };
  function compile(units: number, prices: Instruction[], lifetime: typeof providerLifetime) {
    const data = Buffer.alloc(5);
    data[0] = 2;
    data.writeUInt32LE(units, 1);
    return pipe(
      createTransactionMessage({ version: 0 }),
      message => appendTransactionMessageInstructions([{ programAddress: compute, data }, ...prices, ...instructions], message),
      message => compressTransactionMessageUsingAddressLookupTables(message, alts),
      message => setTransactionMessageFeePayer(address(intent.wallet), message),
      message => setTransactionMessageLifetimeUsingBlockhash(lifetime, message),
      compileTransaction, getBase64EncodedWireTransaction,
    );
  }

  check.stage = "construction";
  // Only the unsigned estimate can replace the blockhash. Use the same confirmed
  // RPC bank's hash and expiry together for the exact review, signing and recovery.
  const [estimate, height] = await Promise.all([
    rpc.simulateTransaction(compile(maximumUnits, [], providerLifetime), { encoding: "base64", commitment: "confirmed",
      minContextSlot: state.minContextSlot, replaceRecentBlockhash: true, sigVerify: false }).send({ abortSignal }),
    rpc.getBlockHeight({ commitment: "confirmed" }).send({ abortSignal }),
  ]);
  const replacement = estimate.value.replacementBlockhash;
  requireEvidence(replacement && typeof replacement.blockhash === "string" &&
    estimate.context.slot >= state.minContextSlot, "invalid-blockhash");
  const lifetime = { blockhash: blockhash(replacement.blockhash),
    lastValidBlockHeight: rpcInteger(replacement.lastValidBlockHeight) };
  requireEvidence(height <= providerLifetime.lastValidBlockHeight && height <= lifetime.lastValidBlockHeight, "expired-build");

  // Jupiter's 20% margin covers the swap. Budget for the wallet before review,
  // reducing the per-CU bid so the original rounded lamport fee cannot increase.
  // Failed estimates still require full simulation of the final packet.
  const consumed = estimate.value.err === null ? Number(rpcInteger(estimate.value.unitsConsumed)) : maximumUnits;
  requireEvidence(consumed > 0 && consumed <= maximumUnits, "unsupported-compute-limit");
  const baseUnits = Math.min(maximumUnits, Math.ceil(consumed * 1.2));
  const units = Math.min(maximumUnits, Math.ceil((consumed + walletUnits) * 1.2));
  const priceData = Buffer.from(price.data);
  const bid = priceData.readBigUInt64LE(1);
  const fee = (limit: number, rate: bigint) => (BigInt(limit) * rate + BigInt(999_999)) / BigInt(1_000_000);
  const cap = fee(baseUnits, bid) * BigInt(1_000_000) / BigInt(units);
  const rate = bid < cap ? bid : cap;
  priceData.writeBigUInt64LE(rate, 1);
  const priority = Number(fee(units, rate));
  const transaction = compile(units, [{ ...price, data: priceData }], lifetime);
  const packet = decodeV0Transaction(transaction);
  const { tables } = await readReferencedLookupTables(rpc, packet, abortSignal);
  for (const lookup of packet.message.addressTableLookups ?? []) {
    const table = tables.get(lookup.lookupTableAddress);
    requireEvidence(table && [...lookup.readonlyIndexes, ...lookup.writableIndexes].every(index =>
      table.addresses[index] === alts[lookup.lookupTableAddress][index]), "build-lookup-mismatch");
  }
  const wire = await resolveV0Transaction(packet, tables);
  requireEvidence(wire.signers.length === 1 && wire.feePayer === intent.wallet &&
    Number.isSafeInteger(priority + 5000), "unexpected-build-payer-or-fees");
  const minimumOutputAtoms = String(floor);
  check.stage = "initial-simulation";
  const effects = await simulate(rpc, transaction, wire, intent, outputAtoms, minimumOutputAtoms, slippageBps, priority,
    { ...state, minContextSlot: estimate.context.slot }, check);
  return { transaction, outputAtoms, minimumOutputAtoms, lastValidBlockHeight: String(lifetime.lastValidBlockHeight),
    economics: { executionMode: "build", gasless: false, slippageBps, networkFeeLamports: effects.feeLamports,
      rentFeeLamports: effects.rentLamports, prioritizationFeeLamports: priority, signatureFeeLamports: 5000,
      firstSlot: String(state.minContextSlot), loadedAddresses: wire.loadedAddresses, effects, outputAtoms, instructionCount: wire.instructions.length } };
}

export async function verifyExternalSimulation(rpc: Rpc, transaction: string,
  intent: Intent & { minimumOutputAtoms: string; economics: Record<string, unknown> }, wire: ResolvedTransaction,
  check: ExternalCheck = { stage: "signed-simulation" }) {
  const { economics } = intent;
  const count = integer(economics.instructionCount, 1, wire.instructions.length);
  const effects = await simulate(rpc, transaction, { ...wire, instructions: wire.instructions.slice(0, count) },
    intent, String(u64(economics.outputAtoms)), intent.minimumOutputAtoms, integer(economics.slippageBps, 0, 9999),
    integer(economics.prioritizationFeeLamports, 0), await swapState(rpc, intent), check, readonlyAssertionTargets(wire, count));
  requireEvidence(effects.feeLamports === economics.networkFeeLamports &&
    effects.rentLamports === economics.rentFeeLamports, "changed-swap-cost");
}
