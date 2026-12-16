import type { SolanaFundingConfig } from "@privy-io/react-auth/solana";
import { associationValidityMs, type WalletAssociation } from "../data/portfolio.mts";
import { fundsFresh } from "./funds-view.mts";

export const mainnetFundingOptions = {
  chain: "solana:mainnet",
} satisfies SolanaFundingConfig;

export function mainnetAssociationFresh(association: WalletAssociation | undefined, sessionScope: string, now: number):
  association is Extract<WalletAssociation, { network: "mainnet" }> {
  if (association?.network !== "mainnet" || association.sessionScope !== sessionScope ||
      !Number.isFinite(association.associationVerifiedAt) || !Number.isFinite(association.expiresAt)) return false;
  // The no-store response is stamped after the server verifies the association.
  // Count the whole request against freshness and the server-side session lifetime.
  const age = now - association.requestedAt;
  const sessionLifetime = association.expiresAt * 1000 - association.associationVerifiedAt;
  return Number.isFinite(age) && age >= 0 && age < associationValidityMs &&
    Number.isFinite(sessionLifetime) && age < sessionLifetime;
}

export const devnetFundingOptions = {
  chain: "solana:devnet",
  defaultFundingMethod: "manual",
  uiConfig: {
    receiveFundsTitle: "Deposit funds",
    receiveFundsSubtitle: "Receive test SOL or USDC on Solana Devnet. Do not send real funds.",
  },
} satisfies SolanaFundingConfig;

export function isLoopback(hostname: string): boolean {
  if (hostname === "localhost" || hostname === "[::1]" || hostname === "::1") return true;
  const parts = hostname.split(".");
  return parts.length === 4 && parts[0] === "127" && parts.every(part => /^(0|[1-9]\d{0,2})$/u.test(part) && Number(part) <= 255);
}
export function fundingPreviewRequest(input: {
  mode: string | undefined; flag: string | undefined; hostname: string;
  sessionValid: boolean; expiresAt: number; selected: string | null;
  associatedWallets: readonly string[] | undefined; fetchedAt: number | undefined;
  failed: boolean; now: number;
}) {
  if (input.mode !== "development" || input.flag !== "true" || !isLoopback(input.hostname) ||
      !input.sessionValid || !Number.isFinite(input.expiresAt) || !Number.isFinite(input.now) || input.expiresAt * 1000 <= input.now || !input.selected ||
      !input.associatedWallets?.includes(input.selected) || input.fetchedAt === undefined ||
      !fundsFresh(input.fetchedAt, input.now, input.failed)) return null;
  return { address: input.selected, options: devnetFundingOptions };
}
