/** Plain Wallet Standard capability view; association is never approval. */
export interface WalletCapabilityView {
  readonly address: string;
  readonly chains: readonly string[];
  readonly features: Readonly<Record<string, unknown>>;
}

export function assertWalletEligible(input: {
  readonly authenticatedUserId: string | null;
  readonly verifiedAssociatedAddresses: readonly string[];
  readonly selectedAddress: string | null;
  readonly wallet: WalletCapabilityView;
  readonly chain: string;
  readonly explicitlyApproved: boolean;
}): void {
  const { authenticatedUserId, verifiedAssociatedAddresses, selectedAddress, wallet, chain, explicitlyApproved } = input;
  if (!authenticatedUserId || !selectedAddress || selectedAddress !== wallet.address ||
      !verifiedAssociatedAddresses.includes(selectedAddress)) throw new Error("wallet-identity-mismatch");
  if (!wallet.chains.includes(chain)) throw new Error("wallet-chain-mismatch");
  const feature = wallet.features["solana:signTransaction"] as
    { signTransaction?: unknown; supportedTransactionVersions?: unknown } | undefined;
  if (typeof feature?.signTransaction !== "function" || !Array.isArray(feature.supportedTransactionVersions) ||
      !feature.supportedTransactionVersions.includes(0)) throw new Error("wallet-v0-unsupported");
  if (!explicitlyApproved) throw new Error("user-approval-required");
}
