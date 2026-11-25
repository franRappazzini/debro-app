import { isValidSolanaAddress, sameAddress } from "../address.mts";

export interface FaucetAccessResult {
  readonly ok: boolean;
  readonly reason: "unauthenticated" | "invalid-wallet" | "unauthorized-wallet" | null;
  readonly userId: string | null;
  readonly wallet: string | null;
}

/**
 * Authentication is not permission to claim: the recipient must be one of the
 * Solana wallets associated with the server-verified Privy user.
 */
export function authorizeRecipient(input: {
  readonly userId: string | null | undefined;
  readonly wallets: readonly string[] | null | undefined;
  readonly wallet: unknown;
}): FaucetAccessResult {
  const deny = (reason: Exclude<FaucetAccessResult["reason"], null>): FaucetAccessResult =>
    ({ ok: false, reason, userId: null, wallet: null });
  if (!input.userId || typeof input.userId !== "string") return deny("unauthenticated");
  if (!isValidSolanaAddress(input.wallet)) return deny("invalid-wallet");
  const wallets = input.wallets;
  if (!Array.isArray(wallets) || wallets.length === 0) return deny("unauthorized-wallet");
  if (!wallets.some((candidate) => sameAddress(candidate, input.wallet as string))) {
    return deny("unauthorized-wallet");
  }
  return { ok: true, reason: null, userId: input.userId, wallet: input.wallet as string };
}
