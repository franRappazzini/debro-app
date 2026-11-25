import "server-only";

import { authorizeRecipient, type FaucetAccessResult } from "./access-rules.mts";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { createWalletResolver } from "@/lib/portfolio/wallets.mts";

let resolveWallets: ReturnType<typeof createWalletResolver> | undefined;

/**
 * Resolve recipient ownership using the same official Node SDK verification and
 * Privy user lookup already used by the read-only portfolio API. No client value
 * other than the transaction-scoped access token and requested address is used.
 */
export async function verifyFaucetRecipient(
  token: string | undefined,
  wallet: unknown,
): Promise<FaucetAccessResult> {
  if (!authenticationConfigured()) return {
    ok: false, reason: "unauthenticated", userId: null, wallet: null,
  };
  const identity = await verifyIdentity(token);
  if (!identity) return { ok: false, reason: "unauthenticated", userId: null, wallet: null };
  resolveWallets ??= createWalletResolver({
    appId: process.env.NEXT_PUBLIC_PRIVY_APP_ID!,
    appSecret: process.env.PRIVY_APP_SECRET!,
  });
  const wallets = await resolveWallets(identity.userId);
  return authorizeRecipient({ userId: identity.userId, wallets, wallet });
}
