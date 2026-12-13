import { getBase58Encoder, isAddress } from "@solana/kit";
import type { WalletAssociation } from "../data/portfolio.mts";
import { tokenPrograms } from "../xstocks/catalog.mts";
import { uiToRawAtoms } from "../xstocks/mint-amounts.mts";
import { mainnetAssociationFresh } from "./funding-preview.mts";
import type { Position } from "./holdings.mts";
import { SOLANA_EXPLORER_BASE } from "./explorer.mts";

// Provider facts for the verified subset. Privy's React SDK exposes a transfer
// wallet action (a request API signed by the user's embedded wallet), not a
// full transfer modal, and fiat payouts are server-side only. See
// docs/evidence/privy-withdraw/README.md. Internal "withdraw" identifiers are
// retained from PR #250; the user-facing capability is Transfer funds.
export const transferChain = "solana" as const;

export type WithdrawSource = { asset: string } | { asset_address: string };

/** Wallet Standard may advertise the CAIP-2 id or the Mainnet genesis-prefixed id. */
export function supportsMainnet(chains: readonly string[]): boolean {
  return chains.some(chain => chain === "solana:mainnet" || chain === "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" ||
    chain.startsWith("solana:mainnet:") || chain.startsWith("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:"));
}
export type TransferAssetKind = "native" | "spl" | "token-2022";
export type WithdrawAsset = {
  key: string;
  symbol: string;
  name: string;
  /** Raw mint decimals. */
  decimals: number;
  /** Exact raw atoms currently available to this wallet. */
  availableAtoms: string;
  /** Display amount in the mint's UI units (scaled when the mint scales). */
  availableUi: string;
  source: WithdrawSource;
  kind: TransferAssetKind;
  mint?: string;
  tokenProgram?: string;
  scaled: boolean;
  multiplier: number;
};

const u64Max = BigInt("18446744073709551615");
const atomsPattern = /^(?:0|[1-9]\d{0,19})$/u;

function atoms(value: unknown): string | null {
  if (typeof value !== "string" || !atomsPattern.test(value) || BigInt(value) > u64Max || value === "0") return null;
  return value;
}

/** Exact plain decimal, never rounded and never grouped for an input value. */
export function exactAmount(atoms: string, decimals: number): string {
  if (!atomsPattern.test(atoms) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error("invalid-amount");
  const digits = atoms.padStart(decimals + 1, "0");
  const whole = decimals === 0 ? digits : digits.slice(0, -decimals);
  const fraction = decimals === 0 ? "" : digits.slice(-decimals).replace(/0+$/u, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/**
 * Parse a user-entered standard-unit amount to exact atoms. Extra fractional
 * digits are rejected rather than rounded, and zero is not a transfer.
 */
export function parseAmount(text: string, decimals: number): string | null {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18 || typeof text !== "string") return null;
  const value = text.trim();
  if (value.length === 0 || value.length > 64 || !/^\d+(?:\.\d+)?$/u.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const significant = fraction.replace(/0+$/u, "");
  if (significant.length > decimals) return null;
  const digits = (whole.replace(/^0+(?=\d)/u, "") + significant.padEnd(decimals, "0")).replace(/^0+(?=\d)/u, "");
  if (digits.length > 20) return null;
  const parsed = BigInt(digits);
  if (parsed > u64Max || parsed === BigInt(0)) return null;
  return parsed.toString();
}

export function amountWithin(atoms: string | null, availableAtoms: string): atoms is string {
  if (atoms === null || !atomsPattern.test(availableAtoms)) return false;
  return BigInt(atoms) <= BigInt(availableAtoms);
}

/** A same-wallet destination is not a withdrawal and is rejected before launch. */
export function destinationState(value: string, source: string): "ok" | "invalid" | "self" {
  const candidate = value.trim();
  if (!isAddress(candidate)) return "invalid";
  return candidate === source ? "self" : "ok";
}

export type TransferAmountSource = Pick<WithdrawAsset, "decimals" | "multiplier" | "scaled" | "availableAtoms">;

/** A plain positive decimal with no more fractional digits than the mint displays. */
export function validUiAmountText(text: string, decimals: number): boolean {
  // Same rule as uiAmountToAtoms: trailing fraction zeros are not significant.
  return typeof text === "string" && Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 &&
    /^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(text) && text.length <= 64 &&
    (text.split(".")[1]?.replace(/0+$/u, "").length ?? 0) <= decimals && !/^0(?:\.0*)?$/u.test(text);
}

/**
 * Exact raw atoms for a typed UI amount of an offered asset, or null when the
 * text is malformed, rounds to zero or exceeds the verified available balance.
 * Scaled mints floor the exact decimal-to-multiplier ratio.
 */
export function uiAmountToAtoms(text: string, asset: TransferAmountSource): string | null {
  if (typeof text !== "string" || !Number.isInteger(asset.decimals) || asset.decimals < 0 || asset.decimals > 18) return null;
  const value = text.trim();
  if (!/^\d+(?:\.\d+)?$/u.test(value) || value.length > 64) return null;
  const fraction = value.split(".")[1] ?? "";
  if (fraction.replace(/0+$/u, "").length > asset.decimals) return null;
  try {
    const raw = uiToRawAtoms(value, asset.decimals, asset);
    if (raw === "0" || !atomsPattern.test(raw)) return null;
    return amountWithin(raw, asset.availableAtoms) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Verified transferable assets for the selected wallet.
 *
 * USDC (legacy SPL, exact six decimals), native SOL and catalog positions are
 * read by the existing portfolio path. Token-2022 positions are included here;
 * the server re-reads the mint and rejects any extension that would change the
 * transfer effects before signing. This is a data-driven rule, not a ticker list.
 */
export function withdrawAssets(input: {
  solLamports?: string;
  usdcAvailableAtoms?: string;
  positions?: readonly Position[];
  now: number;
}): WithdrawAsset[] {
  const result: WithdrawAsset[] = [];
  const usdc = atoms(input.usdcAvailableAtoms);
  if (usdc) result.push({ key: "usdc", symbol: "USDC", name: "USDC", decimals: 6, availableAtoms: usdc,
    availableUi: exactAmount(usdc, 6), source: { asset: "usdc" }, kind: "spl", scaled: false, multiplier: 1 });
  const sol = atoms(input.solLamports);
  if (sol) result.push({ key: "sol", symbol: "SOL", name: "Solana", decimals: 9, availableAtoms: sol,
    availableUi: exactAmount(sol, 9), source: { asset: "sol" }, kind: "native", scaled: false, multiplier: 1 });
  const seen = new Set(result.map(asset => asset.key));
  const positions = [...(input.positions ?? [])].sort((a, b) => a.asset.ticker.localeCompare(b.asset.ticker) ||
    (a.asset.mint ?? "").localeCompare(b.asset.mint ?? ""));
  for (const position of positions) {
    const { mint, tokenProgram } = position.asset;
    const available = atoms(position.rawAmount);
    const knownProgram = tokenProgram === tokenPrograms[0] || tokenProgram === tokenPrograms[1];
    const ui = position.uiAmount;
    if (!mint || !isAddress(mint) || !knownProgram || !Number.isInteger(position.decimals) ||
        position.decimals < 0 || position.decimals > 18 ||
        typeof position.multiplier !== "number" || !Number.isFinite(position.multiplier) || position.multiplier <= 0 ||
        typeof position.scaled !== "boolean" ||
        (position.quantityValidUntil !== undefined && input.now >= position.quantityValidUntil) ||
        (position.multiplierChangeAt !== undefined && input.now >= position.multiplierChangeAt) ||
        !available || seen.has(mint) || !validUiAmountText(ui, position.decimals)) continue;
    seen.add(mint);
    result.push({ key: mint, symbol: position.asset.ticker, name: position.asset.name, decimals: position.decimals,
      availableAtoms: available, availableUi: ui, source: { asset_address: mint },
      kind: tokenProgram === tokenPrograms[1] ? "token-2022" : "spl", mint, tokenProgram,
      scaled: position.scaled, multiplier: position.multiplier });
  }
  return result;
}

export function withdrawSource(asset: WithdrawAsset): WithdrawSource & { chain: typeof transferChain } {
  return { ...asset.source, chain: transferChain };
}

export function withdrawAssociationValid(association: WalletAssociation | undefined, sessionScope: string, now: number) {
  return mainnetAssociationFresh(association, sessionScope, now) && association.mainnetWithdraw === true;
}

/** One stable identifier pair per reviewed attempt: a retry replays the same request. */
export function transferIdentifiers(uuid: () => string) {
  const id = uuid();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id)) throw new Error("invalid-identifier");
  return { nonce: id, referenceId: `debro-withdraw-${id}` };
}

export type WithdrawActionStatus = "pending" | "succeeded" | "failed" | "rejected";

/** Bound a provider call so a dialog action cannot hang on a non-settling request. */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs);
  const timeout = new Promise<never>((_, reject) => {
    if (signal.aborted) { reject(new Error("provider-timeout")); return; }
    signal.addEventListener("abort", () => reject(new Error("provider-timeout")), { once: true });
  });
  return Promise.race([promise, timeout]);
}

/**
 * One provider request identity. It survives closing/reopening the dialog in
 * the same tab so an ambiguous response is retried as a replay, never as a
 * fresh independent transfer.
 *
 * `privy` attempts are wallet actions keyed by nonce/reference id. `standard`
 * attempts are reviewed Solana packets signed by a connected wallet: the
 * unsigned transaction and its message commitment are the retry identity.
 */
export type TransferAttempt = {
  mode: "privy" | "standard";
  key: string;
  symbol: string;
  atoms: string;
  amount: string;
  decimals: number;
  /** Mint scale at attempt time; the amount is a UI amount, not raw units. */
  scaled?: boolean;
  multiplier?: number;
  source: WithdrawSource;
  destination: string;
  /** Embedded wallet action identity. */
  nonce?: string;
  referenceId?: string;
  actionId?: string;
  /** Standard wallet packet identity. */
  transaction?: string;
  messageCommitment?: string;
  blockhash?: string;
  lastValidBlockHeight?: string;
  firstSlot?: string;
  signature?: string;
  slot?: string;
  status?: WithdrawActionStatus;
};

export function transferAttemptKey(wallet: string) {
  return `debro:transfer-attempt:${wallet}`;
}

const base58 = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/u;
const digits = /^(?:0|[1-9]\d{0,19})$/u;

function attemptMode(item: Record<string, unknown>): "privy" | "standard" | null {
  if (item.mode === undefined) return item.nonce !== undefined || item.referenceId !== undefined ? "privy" : null;
  return item.mode === "privy" || item.mode === "standard" ? item.mode : null;
}

/** A stored amount must reproduce its stored raw atoms exactly; malformed input never throws. */
function amountMatches(amount: unknown, atoms: unknown, decimals: number, scale: { scaled: boolean; multiplier: number }) {
  if (typeof amount !== "string" || typeof atoms !== "string") return false;
  try { return uiToRawAtoms(amount, decimals, scale) === atoms; } catch { return false; }
}

/** Accept only a complete, well-formed attempt; anything else is ignored. */
export function parseTransferAttempt(value: string | null | undefined): TransferAttempt | null {
  if (!value) return null;
  let record: unknown;
  try { record = JSON.parse(value); } catch { return null; }
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const item = record as Record<string, unknown>;
  const text = (field: unknown, max: number) => typeof field === "string" && field.length > 0 && field.length <= max;
  const source = item.source;
  const validSource = !!source && typeof source === "object" && ("asset" in source
    ? typeof (source as { asset: unknown }).asset === "string" && text((source as { asset: string }).asset, 32)
    : isAddress((source as { asset_address?: string }).asset_address ?? ""));
  const keyMatchesSource = validSource && ("asset" in (source as object)
    ? item.key === (source as { asset: string }).asset : item.key === (source as { asset_address: string }).asset_address);
  const decimals = item.decimals;
  const mode = attemptMode(item);
  const scaled = item.scaled === true;
  const multiplier = item.multiplier;
  if (!mode || !keyMatchesSource || !text(item.key, 64) || !text(item.symbol, 32) || !text(item.amount, 64) ||
      !Number.isInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 18 ||
      typeof item.atoms !== "string" || !atomsPattern.test(item.atoms) || item.atoms === "0" || BigInt(item.atoms) > u64Max ||
      (item.scaled !== undefined && typeof item.scaled !== "boolean") ||
      (multiplier !== undefined && (typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0)) ||
      (scaled && multiplier === undefined) ||
      // A scaled mint's multiplier can change while an attempt is pending, so
      // its stored UI text is validated structurally; the server re-derives the
      // exact atoms from fresh mint evidence before any broadcast.
      (scaled ? !validUiAmountText(item.amount as string, decimals as number)
        : !amountMatches(item.amount, item.atoms, decimals as number, { scaled, multiplier: (multiplier as number | undefined) ?? 1 })) ||
      !validSource || typeof item.destination !== "string" || !isAddress(item.destination)) return null;
  const actionId = item.actionId;
  const status = item.status === undefined ? undefined : withdrawActionStatus({ status: item.status });
  if ((actionId !== undefined && !text(actionId, 128)) || (item.status !== undefined && status === null)) return null;
  const common = { key: item.key as string, symbol: item.symbol as string, atoms: item.atoms, amount: item.amount as string,
    decimals: decimals as number, source: source as WithdrawSource, destination: item.destination,
    ...(scaled ? { scaled, multiplier: multiplier as number } : {}), ...(status ? { status } : {}) };
  if (mode === "privy") {
    if (scaled || !text(item.nonce, 64) || (item.nonce as string).length < 24 || !text(item.referenceId, 64)) return null;
    return { ...common, mode, nonce: item.nonce as string, referenceId: item.referenceId as string,
      ...(actionId === undefined ? {} : { actionId: actionId as string }) };
  }
  const transaction = item.transaction, commitment = item.messageCommitment;
  const signature = item.signature, slot = item.slot;
  if (typeof transaction !== "string" || transaction.length < 88 || transaction.length > 1644 || transaction.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(transaction) ||
      typeof commitment !== "string" || !/^[0-9a-f]{64}$/u.test(commitment) ||
      typeof item.blockhash !== "string" || !base58.test(item.blockhash) || item.blockhash.length > 44 ||
      typeof item.lastValidBlockHeight !== "string" || !digits.test(item.lastValidBlockHeight) ||
      typeof item.firstSlot !== "string" || !digits.test(item.firstSlot) ||
      (signature !== undefined && (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/u.test(signature))) ||
      (slot !== undefined && (typeof slot !== "string" || !digits.test(slot)))) return null;
  return { ...common, mode, transaction, messageCommitment: commitment, blockhash: item.blockhash,
    lastValidBlockHeight: item.lastValidBlockHeight, firstSlot: item.firstSlot,
    ...(signature === undefined ? {} : { signature: signature as string }),
    ...(slot === undefined ? {} : { slot: slot as string }) };
}

export function withdrawActionTerminal(status: WithdrawActionStatus | null | undefined): status is Exclude<WithdrawActionStatus, "pending"> {
  return status === "succeeded" || status === "failed" || status === "rejected";
}
export function withdrawActionStatus(value: unknown): WithdrawActionStatus | null {
  const status = typeof value === "object" && value !== null && "status" in value ? value.status : undefined;
  return status === "pending" || status === "succeeded" || status === "failed" || status === "rejected" ? status : null;
}

/** Foreground polling budget for provider action status. */
export const transferPollBudgetMs = 30_000;

/**
 * Bounded backoff for provider status reads: 750ms, 1.5s, then 2s. The caller
 * stops at the foreground budget; closing the dialog stops polling entirely.
 */
export function transferPollDelay(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 0) throw new Error("invalid-attempt");
  return Math.min(2_000, 750 * 2 ** Math.min(attempt, 2));
}

/** Short display form of a verified address; the full value stays in the summary rows. */
export function abbreviateAddress(value: string): string {
  return isAddress(value) ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}

/** Public Explorer transaction link for a verified signature; never for arbitrary text. */
export function transactionExplorerUrl(signature: string, cluster: "mainnet" | "devnet"): string | null {
  if (!base58.test(signature) || signature.length < 64 || getBase58Encoder().encode(signature).length !== 64) return null;
  return `${SOLANA_EXPLORER_BASE}/tx/${signature}${cluster === "devnet" ? "?cluster=devnet" : ""}`;
}
