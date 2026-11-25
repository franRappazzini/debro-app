/**
 * Pure helpers for keeping integration-panel state bound to one selected wallet.
 *
 * The panel mounts a fresh, keyed child component for each selected address, so
 * old state is discarded on wallet changes. These helpers are the final guard:
 * a response is displayed only when it was requested by the wallet still shown,
 * and stale in-flight responses are ignored.
 */

export interface WalletScoped<T> {
  readonly wallet: string;
  readonly value: T;
}

/** Return a stored value only when it belongs to the selected wallet. */
export function visibleValue<T>(
  entry: WalletScoped<T> | null | undefined,
  wallet: string | null,
): T | null {
  if (!entry || !wallet) return null;
  return entry.wallet === wallet ? entry.value : null;
}

/** True when an in-flight response no longer belongs to the selected wallet. */
export function isStaleRequest(
  requestedWallet: string | null,
  wallet: string | null,
): boolean {
  return requestedWallet !== wallet;
}
