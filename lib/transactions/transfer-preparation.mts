import {
  address, appendTransactionMessageInstructions, blockhash, compileTransaction, createSolanaRpc, createTransactionMessage,
  getBase64Decoder, getBase64EncodedWireTransaction, getBase58Decoder, isAddress, signature,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Base64EncodedWireTransaction,
  type Instruction, type TransactionMessageBytesBase64, type TransactionSigner,
} from "@solana/kit";
import { getTransferCheckedInstruction } from "@solana-program/token";
import { getTransferSolInstruction } from "@solana-program/system";
import { clockAddress, decimalAmount, rawAtomsToScaledUi, readMintAmountEvidence, readMintClock, uiToRawAtoms } from "../xstocks/mint-amounts.mts";
import { object, tokenPrograms } from "../xstocks/catalog.mts";
import { walletNetworks } from "../portfolio/networks.mts";
import type { Portfolio } from "../portfolio/holdings.mts";
import { associatedTokenAddress, sameTransferPacket, validateTransferPacket, type TransferPlan } from "./transfer-pipeline.mts";

const network = walletNetworks.mainnet;
const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const CREATE_ASSOCIATED_TOKEN_IDEMPOTENT = 1;
/** Hard ceiling on the fee of a transfer message (0.01 SOL). */
export const maxTransferFeeLamports = BigInt(10_000_000);

/** Closed failure vocabulary. Provider text, addresses and logs never cross it. */
export type TransferFailureCode =
  | "invalid_request" | "unauthorized" | "rate_limited" | "unavailable" | "busy"
  | "invalid_amount" | "changed_balance" | "unsupported_asset" | "unsupported_extension"
  | "insufficient_lamports" | "simulation_failed" | "expired" | "changed_transfer"
  | "missing_signature" | "provider_unavailable" | "fee_too_high";

export class TransferFailure extends Error {
  readonly code: TransferFailureCode;
  constructor(code: TransferFailureCode) {
    super(code);
    this.code = code;
  }
}

export type TransferRuntime = {
  rpc: ReturnType<typeof createSolanaRpc>;
  authorize: (token: string, wallet: string) => Promise<{ userId: string; sessionId: string; expiresAt: number; selectedWallet: string }>;
  hasHeldReservations: (wallet: string) => Promise<boolean>;
  readPortfolio: (wallet: string) => Promise<Portfolio>;
  now?: () => number;
};

export type TransferAsset = {
  key: string;
  symbol: string;
  name: string;
  kind: "native" | "spl" | "token-2022";
  mint?: string;
  tokenProgram?: string;
  decimals: number;
  scaled: boolean;
  multiplier: number;
  availableAtoms: string;
  availableUi: string;
  sourceAccounts: { address: string; atoms: string }[];
};

export type PreparedTransfer = {
  wallet: string;
  destination: string;
  assetKey: string;
  symbol: string;
  decimals: number;
  scaled: boolean;
  multiplier: number;
  uiAmount: string;
  rawAtoms: string;
  tokenProgram?: string;
  mint?: string;
  destinationAta?: string;
  createDestinationAta: boolean;
  feeLamports: string;
  rentLamports: string;
  blockhash: string;
  lastValidBlockHeight: string;
  firstSlot: string;
  /** SHA-256 of the compiled message bytes; identifies the reviewed packet. */
  messageCommitment: string;
  transaction: string;
};

/**
 * `feeLamports` is the fee of the exact signed message, including wallet-added
 * priority instructions. `submitted:false` means nothing reached the cluster.
 */
export type SubmittedTransfer = { signature: string; submitted: true | false | "unknown"; feeLamports?: string;
  reason?: "fee_unavailable" | "fee_too_high" | "preflight_failed" };
export type TransferStatus =
  | { status: "pending"; signature: string; slot?: string }
  | { status: "succeeded"; signature: string; slot: string; finalized: boolean }
  | { status: "failed"; signature: string; slot?: string }
  | { status: "expired"; signature: string };

function u64(value: bigint | number | string) {
  const parsed = BigInt(value);
  if (parsed < BigInt(0) || parsed > BigInt("18446744073709551615")) throw new TransferFailure("invalid_amount");
  return parsed;
}

function sum(values: readonly string[]): bigint {
  return values.reduce((total, value) => total + u64(value), BigInt(0));
}

/** The wallet is the fee payer and authority; it signs outside the server. */
function addressOnlySigner(value: string): TransactionSigner<string> {
  return { address: address(value), signTransactions: async () => { throw new Error("wallet-signs-externally"); } } as unknown as TransactionSigner<string>;
}

/**
 * The verified asset snapshot for the selected wallet. Balances come from the
 * server portfolio read; token program, decimals and scale are re-derived from
 * the fresh mint account immediately before the packet is built.
 */
export async function resolveTransferAsset(runtime: TransferRuntime, wallet: string, assetKey: string): Promise<TransferAsset> {
  const now = runtime.now?.() ?? Date.now();
  const portfolio = await runtime.readPortfolio(wallet);
  if (portfolio.fundsStatus !== "fresh" || !portfolio.walletBalances) throw new TransferFailure("unavailable");
  const balances = portfolio.walletBalances.find(item => item.address === wallet);
  if (!balances) throw new TransferFailure("unavailable");
  if (assetKey === "sol") {
    const lamports = u64(balances.solLamports).toString();
    if (lamports === "0") throw new TransferFailure("unsupported_asset");
    return { key: "sol", symbol: "SOL", name: "Solana", kind: "native", decimals: 9, scaled: false, multiplier: 1,
      availableAtoms: lamports, availableUi: decimalAmount(BigInt(lamports), 9), sourceAccounts: [{ address: wallet, atoms: lamports }] };
  }
  if (assetKey === "usdc") {
    const accounts = (portfolio.tokenAccounts ?? []).filter(item => item.owner === wallet && item.mint === network.usdcMint &&
      item.program === network.usdcProgram && item.state === "initialized");
    const available = sum(accounts.map(item => item.atoms));
    if (available === BigInt(0)) throw new TransferFailure("unsupported_asset");
    return { key: "usdc", symbol: "USDC", name: "USDC", kind: "spl", mint: network.usdcMint,
      tokenProgram: network.usdcProgram, decimals: network.usdcDecimals, scaled: false, multiplier: 1,
      availableAtoms: available.toString(), availableUi: decimalAmount(available, network.usdcDecimals),
      sourceAccounts: accounts.map(item => ({ address: item.address, atoms: item.atoms })) };
  }
  const position = portfolio.positions.find(item => item.asset.mint === assetKey && item.asset.verification === "verified");
  const accounts = (portfolio.tokenAccounts ?? []).filter(item => item.owner === wallet && item.mint === assetKey &&
    item.state === "initialized");
  if (!position || !position.asset.tokenProgram || accounts.length === 0) throw new TransferFailure("unsupported_asset");
  if (position.quantityValidUntil !== undefined && now >= position.quantityValidUntil) throw new TransferFailure("changed_balance");
  if (position.multiplierChangeAt !== undefined && now >= position.multiplierChangeAt) throw new TransferFailure("changed_balance");
  const evidence = await readFreshMintEvidence(runtime, assetKey, position.decimals, position.asset.tokenProgram, now);
  const available = sum(accounts.map(item => item.atoms));
  return { key: assetKey, symbol: position.asset.ticker, name: position.asset.name,
    kind: position.asset.tokenProgram === tokenPrograms[1] ? "token-2022" : "spl", mint: assetKey,
    tokenProgram: position.asset.tokenProgram, decimals: evidence.decimals, scaled: evidence.scaled,
    multiplier: evidence.multiplier, availableAtoms: available.toString(),
    availableUi: rawAtomsToScaledUi(available.toString(), evidence, now),
    sourceAccounts: accounts.map(item => ({ address: item.address, atoms: item.atoms })) };
}

async function readFreshMintEvidence(runtime: TransferRuntime, mint: string, decimals: number, tokenProgram: string, now: number) {
  const response = await runtime.rpc.getMultipleAccounts([address(mint), address(clockAddress)], {
    encoding: "jsonParsed", commitment: "finalized",
  }).send({ abortSignal: AbortSignal.timeout(8_000) });
  if (response.value.length !== 2) throw new TransferFailure("unavailable");
  // Classify effect-changing extensions first so they get their explicit code
  // instead of the evidence whitelist's generic rejection.
  assertTransferableMint(response.value[0]);
  const clock = readMintClock(response.value[1], response.context.slot, now);
  const evidence = readMintAmountEvidence(response.value[0], { cluster: "mainnet", mint, decimals, tokenProgram }, clock);
  return { ...evidence, mintAccount: response.value[0] };
}

/**
 * Only extensions that leave an owner-authorized transferChecked exact are
 * offered. A configured transfer hook needs extra accounts, a transfer fee
 * changes the recipient credit, and a paused/frozen mint cannot transfer.
 */
export function assertTransferableMint(mintAccount: unknown): void {
  const data = object(object(mintAccount).data);
  const info = object(object(data.parsed).info);
  const extensions = info.extensions;
  if (extensions === undefined) return;
  if (!Array.isArray(extensions)) throw new TransferFailure("unsupported_extension");
  for (const entry of extensions) {
    const { extension, state } = object(entry);
    const value = object(state);
    if (extension === "transferHook" && value.programId !== null) throw new TransferFailure("unsupported_extension");
    if (extension === "transferFeeConfig") throw new TransferFailure("unsupported_extension");
    if (extension === "pausableConfig" && value.paused === true) throw new TransferFailure("unsupported_extension");
    if (extension === "defaultAccountState" && value.accountState !== "initialized") throw new TransferFailure("unsupported_extension");
  }
}

export function transferPlan(wallet: string, asset: TransferAsset, destination: string, rawAtoms: string,
  destinationAta?: string, createDestinationAta = false): TransferPlan {
  return { wallet, destination, rawAtoms, createDestinationAta,
    ...(asset.mint === undefined ? {} : { mint: asset.mint, tokenProgram: asset.tokenProgram,
      decimals: asset.decimals, destinationAta }),
    sourceAccounts: asset.kind === "native" ? [{ address: wallet, atoms: rawAtoms }] :
      splitSources(asset.sourceAccounts, rawAtoms) };
}

/** Distribute the exact amount over the verified source accounts, largest first. */
export function splitSources(accounts: readonly { address: string; atoms: string }[], rawAtoms: string) {
  const sorted = [...accounts].sort((a, b) => {
    const difference = BigInt(b.atoms) - BigInt(a.atoms);
    return difference > BigInt(0) ? 1 : difference < BigInt(0) ? -1 : a.address.localeCompare(b.address);
  });
  let remaining = u64(rawAtoms);
  const result: { address: string; atoms: string }[] = [];
  for (const account of sorted) {
    if (remaining === BigInt(0)) break;
    const take = BigInt(account.atoms) < remaining ? BigInt(account.atoms) : remaining;
    if (take > BigInt(0)) result.push({ address: account.address, atoms: take.toString() });
    remaining -= take;
  }
  if (remaining !== BigInt(0)) throw new TransferFailure("changed_balance");
  return result;
}

function createAtaInstruction(wallet: string, destinationAta: string, destination: string, mint: string, tokenProgram: string): Instruction {
  return {
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM),
    accounts: [
      { address: address(wallet), role: 3 },
      { address: address(destinationAta), role: 1 },
      { address: address(destination), role: 0 },
      { address: address(mint), role: 0 },
      { address: address(SYSTEM_PROGRAM), role: 0 },
      { address: address(tokenProgram), role: 0 },
    ],
    data: Uint8Array.of(CREATE_ASSOCIATED_TOKEN_IDEMPOTENT),
  };
}

/** Build, fee, simulate and return the exact packet the user will sign. */
export async function prepareTransfer(runtime: TransferRuntime, input: {
  wallet: string; assetKey: string; amount: string; destination: string;
}): Promise<PreparedTransfer> {
  const { wallet, assetKey, amount, destination } = input;
  if (await runtime.hasHeldReservations(wallet)) throw new TransferFailure("busy");
  const asset = await resolveTransferAsset(runtime, wallet, assetKey);
  let rawAtoms: string;
  try { rawAtoms = uiToRawAtoms(amount, asset.decimals, asset); } catch { throw new TransferFailure("invalid_amount"); }
  if (rawAtoms === "0" || u64(rawAtoms) > u64(asset.availableAtoms)) throw new TransferFailure("invalid_amount");

  const instructions: Instruction[] = [];
  let destinationAta: string | undefined;
  let createDestinationAta = false;
  let rentLamports = BigInt(0);
  if (asset.kind === "native") {
    instructions.push(getTransferSolInstruction({ source: addressOnlySigner(wallet), destination: address(destination), amount: BigInt(rawAtoms) }));
  } else {
    destinationAta = await associatedTokenAddress(destination, asset.mint!, asset.tokenProgram!);
    const existing = await runtime.rpc.getAccountInfo(address(destinationAta), { encoding: "base64", commitment: "confirmed" })
      .send({ abortSignal: AbortSignal.timeout(8_000) });
    const source = asset.sourceAccounts[0];
    if (!source) throw new TransferFailure("unavailable");
    if (existing.value === null) {
      createDestinationAta = true;
      instructions.push(createAtaInstruction(wallet, destinationAta, destination, asset.mint!, asset.tokenProgram!));
      const sourceInfo = await runtime.rpc.getAccountInfo(address(source.address), { encoding: "jsonParsed", commitment: "confirmed" })
        .send({ abortSignal: AbortSignal.timeout(8_000) });
      const sourceSpace = Number(object(object(sourceInfo.value).data).space);
      const space = Number.isSafeInteger(sourceSpace) && sourceSpace >= 165 ? sourceSpace : 165;
      rentLamports = await runtime.rpc.getMinimumBalanceForRentExemption(BigInt(space))
        .send({ abortSignal: AbortSignal.timeout(8_000) });
    }
    for (const part of splitSources(asset.sourceAccounts, rawAtoms)) {
      instructions.push(getTransferCheckedInstruction({ source: address(part.address), mint: address(asset.mint!),
        destination: address(destinationAta), authority: addressOnlySigner(wallet),
        amount: BigInt(part.atoms), decimals: asset.decimals }, { programAddress: address(asset.tokenProgram!) }));
    }
  }

  const latest = await runtime.rpc.getLatestBlockhash({ commitment: "confirmed" }).send({ abortSignal: AbortSignal.timeout(8_000) });
  const message = appendTransactionMessageInstructions(instructions, setTransactionMessageLifetimeUsingBlockhash(latest.value,
    setTransactionMessageFeePayer(address(wallet), createTransactionMessage({ version: 0 }))));
  const compiled = compileTransaction(message);
  const transaction = getBase64EncodedWireTransaction(compiled);
  const messageCommitment = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(compiled.messageBytes))),
    byte => byte.toString(16).padStart(2, "0")).join("");
  const fee = await runtime.rpc.getFeeForMessage(getBase64Decoder().decode(compiled.messageBytes) as TransactionMessageBytesBase64,
    { commitment: "confirmed" }).send({ abortSignal: AbortSignal.timeout(8_000) });
  if (fee.value === null) throw new TransferFailure("simulation_failed");
  // Rent for a new destination account is bounded by the simulation below;
  // this early guard covers the fee and the native amount being sent.
  const requiredLamports = BigInt(fee.value) + (asset.kind === "native" ? BigInt(rawAtoms) : BigInt(0));
  if (BigInt(asset.key === "sol" ? asset.availableAtoms : await nativeBalance(runtime, wallet)) < requiredLamports) {
    throw new TransferFailure("insufficient_lamports");
  }
  const simulation = await runtime.rpc.simulateTransaction(transaction,
    { encoding: "base64", commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: true })
    .send({ abortSignal: AbortSignal.timeout(10_000) });
  if (simulation.value.err !== null) {
    const logs = simulation.value.logs?.join(" ") ?? "";
    throw new TransferFailure(/insufficient lamports|insufficient funds/iu.test(logs) ? "insufficient_lamports" : "simulation_failed");
  }
  return { wallet, destination, assetKey, symbol: asset.symbol, decimals: asset.decimals, scaled: asset.scaled,
    multiplier: asset.multiplier, uiAmount: amount, rawAtoms, ...(asset.mint === undefined ? {} : { mint: asset.mint,
      tokenProgram: asset.tokenProgram, destinationAta }), createDestinationAta, feeLamports: String(fee.value),
    rentLamports: rentLamports.toString(), blockhash: latest.value.blockhash,
    lastValidBlockHeight: String(latest.value.lastValidBlockHeight), firstSlot: String(latest.context.slot),
    messageCommitment, transaction };
}

async function nativeBalance(runtime: TransferRuntime, wallet: string) {
  const value = await runtime.rpc.getBalance(address(wallet), { commitment: "confirmed" })
    .send({ abortSignal: AbortSignal.timeout(8_000) });
  return value.value.toString();
}

/** Verify a signed packet against a freshly derived plan before broadcast. */
export async function submitTransfer(runtime: TransferRuntime, input: {
  wallet: string; assetKey: string; amount: string; destination: string; signedTransaction: string;
}): Promise<SubmittedTransfer> {
  const { wallet, signedTransaction } = input;
  if (!isAddress(input.destination) || input.destination === wallet) throw new TransferFailure("invalid_request");
  const asset = await resolveTransferAsset(runtime, wallet, input.assetKey);
  let rawAtoms: string;
  try { rawAtoms = uiToRawAtoms(input.amount, asset.decimals, asset); } catch { throw new TransferFailure("invalid_amount"); }
  if (rawAtoms === "0" || u64(rawAtoms) > u64(asset.availableAtoms)) throw new TransferFailure("invalid_amount");
  if (await runtime.hasHeldReservations(wallet)) throw new TransferFailure("busy");

  const { decodeV0Transaction, resolveV0Transaction } = await import("./wire.mts");
  let parsed: ReturnType<typeof decodeV0Transaction>;
  try { parsed = decodeV0Transaction(signedTransaction); } catch { throw new TransferFailure("invalid_request"); }
  if (parsed.slots.some(slot => !slot.some(Boolean))) throw new TransferFailure("missing_signature");
  let wire;
  try { wire = await resolveV0Transaction(parsed); } catch { throw new TransferFailure("changed_transfer"); }
  if (wire.signers.length !== 1 || wire.signers[0] !== wallet || wire.feePayer !== wallet) throw new TransferFailure("changed_transfer");

  const destinationAta = asset.kind === "native" ? undefined :
    await associatedTokenAddress(input.destination, asset.mint!, asset.tokenProgram!);
  // The packet decides whether it creates the destination ATA; the validator
  // then requires that exact create, never a different account.
  const createDestinationAta = wire.instructions.some(instruction => instruction.program === ASSOCIATED_TOKEN_PROGRAM);
  if (destinationAta !== undefined && !createDestinationAta) {
    // Without a create instruction the destination token account must exist.
    const existing = await runtime.rpc.getAccountInfo(address(destinationAta), { encoding: "base64", commitment: "confirmed" })
      .send({ abortSignal: AbortSignal.timeout(8_000) });
    if (existing.value === null) throw new TransferFailure("changed_transfer");
  }
  const plan = transferPlan(wallet, asset, input.destination, rawAtoms, destinationAta, createDestinationAta);
  const validated = validateTransferPacket({ feePayer: wire.feePayer, signers: wire.signers,
    instructions: wire.instructions.map(instruction => ({ program: instruction.program, accounts: instruction.accounts,
      data: Uint8Array.from(instruction.data ?? []) })) }, plan);
  if (!validated.ok) throw new TransferFailure("changed_transfer");

  const valid = await runtime.rpc.isBlockhashValid(blockhash(wire.recentBlockhash), { commitment: "confirmed" })
    .send({ abortSignal: AbortSignal.timeout(8_000) }).catch(() => null);
  if (!valid?.value) throw new TransferFailure("expired");
  const signature = getBase58Decoder().decode(parsed.slots[0]);
  // The final message is authoritative for the fee the user actually pays,
  // including any wallet-added priority-fee instructions. An extreme
  // wallet-added price is refused before broadcast, not silently paid.
  const actualFee = await runtime.rpc.getFeeForMessage(
    getBase64Decoder().decode(wire.messageBytes) as TransactionMessageBytesBase64,
    { commitment: "confirmed" }).send({ abortSignal: AbortSignal.timeout(8_000) }).catch(() => null);
  // The ceiling fails closed: an unreadable fee is not broadcast either.
  if (actualFee === null || actualFee.value === null) return { signature, submitted: false, reason: "fee_unavailable" };
  const feeLamports = String(actualFee.value);
  if (actualFee.value > maxTransferFeeLamports) {
    return { signature, submitted: false, reason: "fee_too_high", feeLamports };
  }
  const result = (submitted: true | false | "unknown"): SubmittedTransfer => ({ signature, submitted, feeLamports });
  try {
    await runtime.rpc.sendTransaction(signedTransaction as Base64EncodedWireTransaction,
      { encoding: "base64", preflightCommitment: "confirmed", maxRetries: BigInt(0) })
      .send({ abortSignal: AbortSignal.timeout(15_000) });
    return result(true);
  } catch (error) {
    if (alreadyProcessed(error)) return result(true);
    if (preflightRejection(error)) return { ...result(false), reason: "preflight_failed" };
    // Ambiguous: the packet may have reached the cluster. Keep the known
    // signature and let the caller reconcile its status; never resend blindly.
    return result("unknown");
  }
}

function alreadyProcessed(error: unknown) {
  const text = error instanceof Error ? error.message : "";
  return /already ?processed|already been processed/iu.test(text);
}

function preflightRejection(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const context = "context" in error ? error.context as { __code?: unknown } | undefined : undefined;
  return context?.__code === -32002;
}

/**
 * Read RPC status for a known signature. Confirmed success requires no
 * execution error. Absence is only called expired once the blockhash is
 * invalid *and* finalization passed the packet's last valid block height:
 * a processed-but-unconfirmed packet is still indexed by the first read, and
 * fork/indexing lag must never be reported as "no funds moved".
 */
export async function readTransferStatus(runtime: TransferRuntime, input: {
  signature: string; blockhash?: string; lastValidBlockHeight?: string;
}): Promise<TransferStatus> {
  let id;
  try { id = signature(input.signature); } catch { throw new TransferFailure("invalid_request"); }
  const statuses = await runtime.rpc.getSignatureStatuses([id], { searchTransactionHistory: true })
    .send({ abortSignal: AbortSignal.timeout(8_000) });
  const status = statuses.value[0];
  if (!status) {
    if (input.blockhash !== undefined && isAddress(input.blockhash) && input.lastValidBlockHeight !== undefined &&
        /^(?:0|[1-9]\d{0,19})$/u.test(input.lastValidBlockHeight)) {
      const valid = await runtime.rpc.isBlockhashValid(blockhash(input.blockhash), { commitment: "confirmed" })
        .send({ abortSignal: AbortSignal.timeout(8_000) }).catch(() => null);
      if (valid?.value === false) {
        const finalized = await runtime.rpc.getBlockHeight({ commitment: "finalized" })
          .send({ abortSignal: AbortSignal.timeout(8_000) }).catch(() => null);
        if (finalized !== null && finalized > BigInt(input.lastValidBlockHeight)) {
          return { status: "expired", signature: input.signature };
        }
      }
    }
    return { status: "pending", signature: input.signature };
  }
  const slot = String(status.slot);
  if (status.err !== null && status.err !== undefined) return { status: "failed", signature: input.signature, slot };
  if (status.confirmationStatus !== "confirmed" && status.confirmationStatus !== "finalized") {
    return { status: "pending", signature: input.signature, slot };
  }
  return { status: "succeeded", signature: input.signature, slot, finalized: status.confirmationStatus === "finalized" };
}

/**
 * Bounded history scan for a signed packet whose wallet response was lost.
 * Pages run newest-first until the page's tail predates the prepared packet's
 * blockhash slot, so an absence is only conclusive after the whole possible
 * window was scanned. An exhausted budget keeps the attempt pending.
 */
export async function findTransferSignature(runtime: TransferRuntime, input: {
  wallet: string; transaction: string; firstSlot: string; lastValidBlockHeight?: string;
}): Promise<{ signature?: string; scanned: boolean; expired: boolean }> {
  const { decodeV0Transaction, resolveV0Transaction } = await import("./wire.mts");
  let original;
  try { original = decodeV0Transaction(input.transaction); } catch { throw new TransferFailure("invalid_request"); }
  if (!isAddress(input.wallet) || !/^(?:0|[1-9]\d{0,19})$/u.test(input.firstSlot)) throw new TransferFailure("invalid_request");
  const packetOf = (wire: Awaited<ReturnType<typeof resolveV0Transaction>>) => ({ feePayer: wire.feePayer,
    signers: wire.signers, recentBlockhash: wire.recentBlockhash,
    instructions: wire.instructions.map(instruction => ({ program: instruction.program, accounts: instruction.accounts,
      data: Uint8Array.from(instruction.data ?? []) })) });
  let prepared;
  try { prepared = packetOf(await resolveV0Transaction(original)); } catch { throw new TransferFailure("invalid_request"); }
  const first = BigInt(input.firstSlot);
  const pageSize = 25;
  let before: string | undefined;
  let scanned = false;
  let reads = 0;
  for (let page = 0; page < 10; page++) {
    const rows = await runtime.rpc.getSignaturesForAddress(address(input.wallet), { commitment: "confirmed",
      limit: pageSize, ...(before === undefined ? {} : { before: signature(before) }) }).send({ abortSignal: AbortSignal.timeout(10_000) });
    for (const row of rows) {
      if (row.slot < first) continue;
      // Per-request read budget: an exhausted scan stays pending and can be
      // resumed by another explicit status check, never guessed.
      if (reads++ >= 40) return { scanned: false, expired: false };
      let packet;
      try {
        packet = await runtime.rpc.getTransaction(row.signature, { commitment: "confirmed", encoding: "base64",
          maxSupportedTransactionVersion: 0 }).send({ abortSignal: AbortSignal.timeout(8_000) });
      } catch {
        // A failed read is not absence: an unread row could be our transfer.
        return { scanned: false, expired: false };
      }
      if (!packet || packet.transaction?.[1] !== "base64") {
        // Null or unexpected encoding for a row inside the window is
        // inconclusive, never proof that the transfer did not land.
        return { scanned: false, expired: false };
      }
      let raw;
      try { raw = decodeV0Transaction(packet.transaction[0]); } catch { continue; }
      let candidate;
      try { candidate = packetOf(await resolveV0Transaction(raw)); } catch {
        // An unresolvable message (e.g. lookup tables) cannot be ours unless
        // its raw bytes are identical; never let it silently prove absence.
        if (Buffer.from(raw.messageBytes).equals(Buffer.from(original.messageBytes))) {
          return { signature: row.signature, scanned: true, expired: false };
        }
        continue;
      }
      // Wallet-added ComputeBudget instructions are allowed, so compare the
      // core packet rather than raw message bytes.
      if (sameTransferPacket(prepared, candidate)) {
        return { signature: row.signature, scanned: true, expired: false };
      }
    }
    const tail = rows.at(-1);
    if (rows.length < pageSize || (tail !== undefined && tail.slot < first)) { scanned = true; break; }
    before = tail?.signature;
  }
  if (!scanned) return { scanned: false, expired: false };
  const valid = await runtime.rpc.isBlockhashValid(blockhash(original.message.lifetimeToken),
    { commitment: "confirmed" }).send({ abortSignal: AbortSignal.timeout(8_000) }).catch(() => null);
  if (valid?.value !== false) return { scanned: true, expired: false };
  // Same proof as the status path: a processed-but-unconfirmed packet may still
  // confirm, so absence is only conclusive after finalization passes expiry.
  if (input.lastValidBlockHeight === undefined || !/^(?:0|[1-9]\d{0,19})$/u.test(input.lastValidBlockHeight)) {
    return { scanned: true, expired: false };
  }
  const finalized = await runtime.rpc.getBlockHeight({ commitment: "finalized" })
    .send({ abortSignal: AbortSignal.timeout(8_000) }).catch(() => null);
  return { scanned: true, expired: finalized !== null && finalized > BigInt(input.lastValidBlockHeight) };
}
