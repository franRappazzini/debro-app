/**
 * Presentation rules for DeBro Demo asset balances.
 *
 * The DeBro Demo mints (dSTOCK, dUSDC) are deliberately separate from the
 * verified xStocks catalog, so they are never merged into portfolio positions
 * or given a USD valuation. These helpers only describe the selected wallet's
 * own Devnet balances from the existing `DirectSnapshotDTO` contract.
 */

import type { DirectSnapshotDTO } from "./types.mts";
import { formatAtomsDisplay } from "./view.mts";

export type DemoAssetId = "dSTOCK" | "dUSDC" | "sol";

export type DemoAssetsState = "no-wallet" | "loading" | "ready" | "empty" | "stale" | "error";

/**
 * One available balance. `available` is null when there is no associated token
 * account (or no usable SOL reading); it is never coerced to a fabricated zero.
 */
export interface DemoAssetBalance {
  readonly id: DemoAssetId;
  readonly available: string | null;
}

export interface DemoAssetsView {
  readonly state: DemoAssetsState;
  readonly balances: readonly DemoAssetBalance[];
  /** True only when a real Devnet snapshot for this exact wallet backs the values. */
  readonly settled: boolean;
  /** True while a newer read is in flight over preserved data. */
  readonly refreshing: boolean;
}

const demoIds = ["dSTOCK", "dUSDC"] as const;
const tokenDecimals = 6;
const lamportDecimals = 9;

function atomsDisplay(value: string | null | undefined, decimals: number): string | null {
  return typeof value === "string" && /^\d+$/u.test(value)
    ? formatAtomsDisplay(value, decimals)
    : null;
}

/**
 * Derive what the UI may show. Only a Devnet snapshot whose `walletAddress`
 * matches the currently selected wallet is usable, so a late response for a
 * previous wallet can never leak balances between wallets.
 *
 * Delivery of demo funds is expressed by the balances themselves, so an empty
 * (all-zero / no-ATA) snapshot is an explicit empty state, not an error.
 */
export function demoAssetsView(input: {
  readonly wallet: string | null;
  readonly authenticated: boolean;
  readonly snapshot: DirectSnapshotDTO | null;
  /** True when the most recent read failed; preserved data becomes stale. */
  readonly failed: boolean;
  readonly refreshing: boolean;
}): DemoAssetsView {
  const { wallet, snapshot, failed, refreshing } = input;
  if (!wallet || !input.authenticated) {
    return { state: "no-wallet", balances: [], settled: false, refreshing: false };
  }
  const usable = snapshot !== null && snapshot.walletAddress === wallet && snapshot.network === "devnet"
    ? snapshot
    : null;
  if (usable === null) {
    return failed
      ? { state: "error", balances: [], settled: false, refreshing }
      : { state: "loading", balances: [], settled: false, refreshing };
  }

  const tokens = usable.tokens ?? [];
  // A positive native or token amount is what makes the wallet funded. Raw
  // atoms are inspected directly, so a rounded display value can never decide it.
  const positive = (value: string | null | undefined) =>
    typeof value === "string" && /^\d+$/u.test(value) && BigInt(value) > BigInt(0);
  let funded = positive(usable.lamports);
  const balances: DemoAssetBalance[] = demoIds.map((id) => {
    const token = tokens.find((entry) => entry.symbol === id);
    if (token?.exists === true && positive(token.balance)) funded = true;
    return {
      id,
      available: token?.exists === true
        ? (token.balanceDisplay ?? atomsDisplay(token.balance, tokenDecimals))
        : null,
    };
  });
  balances.push({ id: "sol", available: atomsDisplay(usable.lamports, lamportDecimals) });

  const state: DemoAssetsState = failed ? "stale" : funded ? "ready" : "empty";
  return { state, balances, settled: true, refreshing };
}

/** The available amount for one asset, or null when it is not available. */
export function demoAssetAmount(view: DemoAssetsView, id: DemoAssetId): string | null {
  return view.balances.find((entry) => entry.id === id)?.available ?? null;
}
