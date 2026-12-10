import { isAddress } from "@solana/kit";
import type { WalletAssociation } from "../data/portfolio.mts";
import { tokenPrograms } from "../xstocks/catalog.mts";
import { mainnetAssociationFresh } from "./funding-preview.mts";
import type { Position } from "./holdings.mts";

// Provider facts for the verified subset. Privy's React SDK exposes a transfer
// wallet action (a request API signed by the user's embedded wallet), not a
// full transfer modal, and fiat payouts are server-side only. See
// docs/evidence/privy-withdraw/README.md. Internal "withdraw" identifiers are
// retained from PR #250; the user-facing capability is Transfer funds.
export const transferChain = "solana" as const;

export type WithdrawSource = { asset: string } | { asset_address: string };
export type WithdrawAsset = {
  key: string;
  symbol: string;
  name: string;
  decimals: number;
  availableAtoms: string;
  source: WithdrawSource;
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

/**
 * Verified withdrawable assets for the selected wallet.
 *
 * USDC (legacy SPL, exact six decimals) and native SOL are read by the
 * existing portfolio path. A token position is exposed only when its mint is
 * legacy SPL and its verified mint evidence proves no UI scaling: Token-2022
 * (including scaled UI amounts, hooks or delegates) is not exposed because the
 * provider transfer request takes standard units and its raw-amount semantics
 * for those mints cannot be verified here. This is a data-driven rule, not a
 * ticker list.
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
    source: { asset: "usdc" } });
  const sol = atoms(input.solLamports);
  if (sol) result.push({ key: "sol", symbol: "SOL", name: "Solana", decimals: 9, availableAtoms: sol,
    source: { asset: "sol" } });
  const seen = new Set(result.map(asset => asset.key));
  const positions = [...(input.positions ?? [])].sort((a, b) => a.asset.ticker.localeCompare(b.asset.ticker) ||
    (a.asset.mint ?? "").localeCompare(b.asset.mint ?? ""));
  for (const position of positions) {
    const { mint, tokenProgram } = position.asset;
    const available = atoms(position.rawAmount);
    if (!mint || !isAddress(mint) || tokenProgram !== tokenPrograms[0] || position.scaled ||
        position.multiplier !== 1 || !Number.isInteger(position.decimals) || position.decimals < 0 || position.decimals > 18 ||
        (position.quantityValidUntil !== undefined && input.now >= position.quantityValidUntil) ||
        (position.multiplierChangeAt !== undefined && input.now >= position.multiplierChangeAt) ||
        !available || seen.has(mint)) continue;
    seen.add(mint);
    result.push({ key: mint, symbol: position.asset.ticker, name: position.asset.name, decimals: position.decimals,
      availableAtoms: available, source: { asset_address: mint } });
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
 */
export type TransferAttempt = {
  key: string;
  symbol: string;
  atoms: string;
  amount: string;
  decimals: number;
  source: WithdrawSource;
  destination: string;
  nonce: string;
  referenceId: string;
  actionId?: string;
  status?: WithdrawActionStatus;
};

export function transferAttemptKey(wallet: string) {
  return `debro:transfer-attempt:${wallet}`;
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
  if (!keyMatchesSource || !text(item.key, 64) || !text(item.symbol, 32) || !text(item.amount, 64) ||
      !Number.isInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 18 ||
      parseAmount(item.amount as string, decimals as number) !== item.atoms ||
      typeof item.atoms !== "string" || !atomsPattern.test(item.atoms) || BigInt(item.atoms) > u64Max ||
      !validSource || typeof item.destination !== "string" || !isAddress(item.destination) ||
      !text(item.nonce, 64) || (item.nonce as string).length < 24 || !text(item.referenceId, 64)) return null;
  const actionId = item.actionId;
  const status = item.status === undefined ? undefined : withdrawActionStatus({ status: item.status });
  if ((actionId !== undefined && !text(actionId, 128)) || (item.status !== undefined && status === null)) return null;
  return { key: item.key as string, symbol: item.symbol as string, atoms: item.atoms, amount: item.amount as string,
    decimals: decimals as number, source: source as WithdrawSource, destination: item.destination, nonce: item.nonce as string,
    referenceId: item.referenceId as string,
    ...(actionId === undefined ? {} : { actionId: actionId as string }), ...(status ? { status } : {}) };
}
export function withdrawActionTerminal(status: WithdrawActionStatus | null | undefined): status is Exclude<WithdrawActionStatus, "pending"> {
  return status === "succeeded" || status === "failed" || status === "rejected";
}
export function withdrawActionStatus(value: unknown): WithdrawActionStatus | null {
  const status = typeof value === "object" && value !== null && "status" in value ? value.status : undefined;
  return status === "pending" || status === "succeeded" || status === "failed" || status === "rejected" ? status : null;
}
