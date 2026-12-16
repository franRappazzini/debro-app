export function selectedAddress(wallets: readonly { address: string }[], preference: string | null): string | null {
  if (wallets.length === 1) return wallets[0].address;
  return preference && wallets.some(wallet => wallet.address === preference) ? preference : null;
}
export function formatAtoms(value: string, decimals: number): string {
  if (!/^\d+$/u.test(value)) throw new Error("Invalid amount");
  const digits = value.replace(/^0+(?=\d)/u, "").padStart(decimals + 1, "0");
  const whole = decimals ? digits.slice(0, -decimals) : digits;
  const fraction = decimals ? digits.slice(-decimals).replace(/0+$/u, "") : "";
  return whole.replace(/\B(?=(\d{3})+(?!\d))/gu, ",") + (fraction ? `.${fraction}` : "");
}
const fundsFreshMs = 60_000;
export const portfolioRefreshMs = 5 * 60_000;

export function fundsFresh(fetchedAt: number, now: number, failed: boolean) {
  return !failed && now - fetchedAt < fundsFreshMs;
}
export async function copyAddress(clipboard: Pick<Clipboard, "writeText"> | undefined, address: string): Promise<"copied" | "error"> {
  if (!clipboard) return "error";
  try { await clipboard.writeText(address); return "copied"; } catch { return "error"; }
}

const indexedRetrievalFreshMs = 120_000;
const indexedObservationFreshMs = 180_000;

/** Display only. An undefined observation denotes a direct RPC snapshot. */
export function portfolioDisplayFreshness(fetchedAt: number, observedAt: number | null | undefined, now: number, degraded: boolean) {
  const retrievalAge = now - fetchedAt;
  if (degraded || !Number.isFinite(retrievalAge) || retrievalAge > portfolioRefreshMs) return "stale";
  if (observedAt === undefined) return fundsFresh(fetchedAt, now, false) ? "fresh" : "cached";
  // Once retrieved, a normally aging snapshot remains indicative for one
  // refresh cycle. A provider observation that was already too old on arrival
  // stays degraded even when the request itself just completed.
  if (observedAt === null || !Number.isFinite(observedAt) || fetchedAt - observedAt >= indexedObservationFreshMs) return "stale";
  return retrievalAge < indexedRetrievalFreshMs && now - observedAt < indexedObservationFreshMs ? "fresh" : "cached";
}
