import { PrivyClient, type PrivyClientOptions } from "@privy-io/node";
import { isAddress } from "@solana/kit";
import { object } from "../xstocks/catalog.mts";

// Only call with the ID returned by official access-token verification.
export function createWalletResolver(options: PrivyClientOptions) {
  const sdk = new PrivyClient({ maxRetries: 0, timeout: 8_000, ...options });
  return async (userId: string) => associatedWallets(await sdk.users()._get(userId), userId);
}
export function associatedWallets(value: unknown, userId: string): string[] {
  const user = object(value);
  if (user.id !== userId || !Array.isArray(user.linked_accounts) || user.linked_accounts.length > 200) throw new Error("Invalid user");
  const wallets = new Set<string>();
  for (const value of user.linked_accounts) {
    const account = object(value);
    if (account.type !== "wallet" || account.chain_type !== "solana") continue;
    if (typeof account.address !== "string" || !isAddress(account.address)) throw new Error("Invalid wallet");
    wallets.add(account.address);
  }
  if (wallets.size > 10) throw new Error("Wallet limit exceeded");
  return [...wallets];
}
