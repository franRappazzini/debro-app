import { signApprovedPrivyTransaction } from "./privy-signing.mts";
import type { TransactionRepository, FixtureApproval, OfflinePreparation, TransactionOwner } from "./repository.mts";

type SigningInput = Parameters<typeof signApprovedPrivyTransaction>[0];

/** Offline signing adapter wiring. The caller supplies a mocked wallet. */
export async function signPersistedFixture(input: {
  readonly repository: TransactionRepository;
  readonly owner: TransactionOwner;
  readonly intentId: string;
  readonly approval: FixtureApproval;
  readonly preparation: OfflinePreparation;
  readonly wallet: SigningInput["wallet"];
  readonly verifiedAssociatedAddresses: readonly string[];
  readonly selectedAddress: string | null;
}): Promise<string> {
  const { repository, intentId, wallet, selectedAddress } = input;
  const { owner, approval, preparation, verifiedAssociatedAddresses } = structuredClone({
    owner: input.owner, approval: input.approval, preparation: input.preparation,
    verifiedAssociatedAddresses: input.verifiedAssociatedAddresses,
  });
  if (selectedAddress !== owner.wallet || wallet.address !== owner.wallet ||
      !verifiedAssociatedAddresses.includes(owner.wallet)) throw new Error("wallet-identity-mismatch");
  const record = await repository.beginSigning(owner, intentId, approval, preparation);
  if (repository.now() >= record.intent.expiresAt) throw new Error("expired-transaction-evidence");
  const signed = await signApprovedPrivyTransaction({
    authenticatedUserId: owner.userId, verifiedAssociatedAddresses, selectedAddress, wallet,
    chain: approval.chain, encodedTransaction: preparation.result.order.transaction, expected: preparation.evidence.wire, approval,
  });
  return Buffer.from(signed).toString("base64");
}
