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
export function fundsFresh(fetchedAt: number, now: number, failed: boolean) {
  return !failed && now - fetchedAt < 60_000;
}
export function depositAddress(state: string, selected: { address: string } | null, fresh: boolean): string | null {
  return state === "fresh" && fresh ? selected?.address ?? null : null;
}
export async function copyAddress(clipboard: Pick<Clipboard, "writeText"> | undefined, address: string): Promise<"copied" | "error"> {
  if (!clipboard) return "error";
  try { await clipboard.writeText(address); return "copied"; } catch { return "error"; }
}
