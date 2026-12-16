import { PrivyClient, type PrivyClientOptions } from "@privy-io/node";
import { isAddress } from "@solana/kit";
import { object } from "../xstocks/catalog.mts";

// Only call with the ID returned by official access-token verification.
export function createWalletKindResolver(options: PrivyClientOptions) {
  const sdk = new PrivyClient({ maxRetries: 0, timeout: 8_000, ...options });
  return async (userId: string) => associatedWalletKinds(await sdk.users()._get(userId), userId);
}

export function createWalletResolver(options: PrivyClientOptions) {
  const resolve = createWalletKindResolver(options);
  return async (userId: string) => [...(await resolve(userId)).keys()];
}

export function associatedWallets(value: unknown, userId: string): string[] {
  return [...associatedWalletKinds(value, userId).keys()];
}

// Privy's LinkedAccountSolana has wallet_client "unknown" regardless of brand.
// Keep ambiguous associations readable for portfolio and prior-order recovery.
export function associatedWalletKinds(value: unknown, userId: string) {
  const user = object(value);
  if (user.id !== userId || !Array.isArray(user.linked_accounts)) throw new Error("Invalid user");
  const wallets = new Map<string, "embedded" | "external" | null>();
  for (const value of user.linked_accounts) {
    const account = object(value);
    if (account.type !== "wallet" || account.chain_type !== "solana") continue;
    if (typeof account.address !== "string" || !isAddress(account.address)) throw new Error("Invalid wallet");
    const { wallet_client: client, wallet_client_type: type, connector_type: connector } = account;
    const kind = client === "privy" && type === "privy" && connector === "embedded" ? "embedded"
      : client === "unknown" && type !== "privy" && connector !== "embedded" ? "external" : null;
    const previous = wallets.get(account.address);
    wallets.set(account.address, previous === undefined || previous === kind ? kind : null);
  }
  return wallets;
}
