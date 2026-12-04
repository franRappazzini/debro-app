import type { ConnectedStandardSolanaWallet, useSignTransaction } from "@privy-io/react-auth/solana";
import { assertWalletEligible } from "./wallet.mts";
import { decodeTransactionBase64, inspectV0Transaction, validateWalletSignature, type WireExpectations } from "./wire.mts";

type SolanaChain = "solana:devnet" | "solana:mainnet";
type PrivySign = ConnectedStandardSolanaWallet["signTransaction"];
type PrivySigningWallet = Pick<ConnectedStandardSolanaWallet, "address" | "standardWallet"> & {
  // Expose only the single-transaction form of the SDK's overloaded method.
  signTransaction(input: Parameters<PrivySign>[number]): Promise<Awaited<ReturnType<PrivySign>>[number]>;
};

export class PrivySigningFailure extends Error {
  readonly reason: "cancelled" | "timeout" | "unmounted" | "sdk_rejected";
  constructor(reason: PrivySigningFailure["reason"]) {
    super(reason);
    this.reason = reason;
  }
}

export function isPrivySigningCancellation(error: unknown) {
  if (error instanceof PrivySigningFailure) return error.reason === "cancelled";
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? error.code : undefined;
  const message = "message" in error ? error.message : undefined;
  return code === 4001 || code === "4001" || code === "ACTION_REJECTED" || code === "user_rejected" ||
    code === "user_rejected_request" || code === "modal_closed" || (typeof message === "string" &&
      /^(User rejected (the )?request\.?|User exited the modal before submitting the transaction)$/iu.test(message));
}

/** Use Privy's embedded sign-only path after app consent. External wallets keep their own prompts. */
export function privySigningWallet(wallet: ConnectedStandardSolanaWallet,
  signTransaction: ReturnType<typeof useSignTransaction>["signTransaction"], options: {
    embedded: boolean; timeoutMs: number; expiresAt?: number; signal?: AbortSignal;
  }): PrivySigningWallet {
  return { address: wallet.address, standardWallet: wallet.standardWallet, async signTransaction(input) {
    const { signal, embedded } = options;
    const timeoutMs = Math.min(options.timeoutMs, (options.expiresAt ?? Infinity) - Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort = () => {};
    try {
      if (signal?.aborted) throw new PrivySigningFailure("unmounted");
      if (timeoutMs <= 0) throw new PrivySigningFailure("timeout");
      const stopped = new Promise<never>((_, reject) => {
        abort = () => reject(new PrivySigningFailure("unmounted"));
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => reject(new PrivySigningFailure("timeout")), timeoutMs);
      });
      const signing = Promise.resolve().then(() => {
        if (signal?.aborted) throw new PrivySigningFailure("unmounted");
        return signTransaction({ ...input, wallet,
          ...(embedded ? { options: { uiOptions: { showWalletUIs: false } } } : {}) });
      });
      return await Promise.race([signing, stopped]);
    } catch (error) {
      if (error instanceof PrivySigningFailure) throw error;
      throw new PrivySigningFailure(isPrivySigningCancellation(error) ? "cancelled" : "sdk_rejected");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  } };
}

interface MessageApproval {
  readonly userId: string;
  readonly wallet: string;
  readonly chain: SolanaChain;
  readonly messageCommitment: string;
}

/**
 * Sign-only adapter. Callers obtain association and approval from the server.
 * An approval records the user's explicit consent to an independently reviewed message.
 */
export async function signApprovedPrivyTransaction(input: {
  readonly authenticatedUserId: string | null;
  readonly verifiedAssociatedAddresses: readonly string[];
  readonly selectedAddress: string | null;
  readonly wallet: PrivySigningWallet;
  readonly chain: SolanaChain;
  readonly encodedTransaction: string;
  readonly expected: WireExpectations;
  readonly approval: MessageApproval | null;
  readonly onStage?: (stage: "requesting" | "signature") => void;
}) {
  const { wallet, chain, approval, encodedTransaction, expected } = input;
  const selectedWallet = wallet.address;
  const account = wallet.standardWallet.accounts.find(account => account.address === selectedWallet);
  assertWalletEligible({
    authenticatedUserId: input.authenticatedUserId,
    verifiedAssociatedAddresses: input.verifiedAssociatedAddresses,
    selectedAddress: input.selectedAddress,
    wallet: {
      address: selectedWallet,
      chains: wallet.standardWallet.chains.filter(chain => account?.chains.includes(chain)),
      features: account?.features.includes("solana:signTransaction") ? wallet.standardWallet.features : {},
    },
    chain,
    explicitlyApproved: !!approval && approval.userId === input.authenticatedUserId &&
      approval.wallet === selectedWallet && approval.chain === chain,
  });

  const approvedCommitment = approval?.messageCommitment;
  const { messageCommitment, signers } = await inspectV0Transaction(encodedTransaction, expected);
  if (messageCommitment !== approvedCommitment) throw new Error("unapproved-transaction-message");
  if (!signers.some(signer => signer === selectedWallet) || wallet.address !== selectedWallet) {
    throw new Error("unexpected-wallet-signer");
  }

  const original = decodeTransactionBase64(encodedTransaction);
  input.onStage?.("requesting");
  const response = await wallet.signTransaction({ transaction: original.slice(), chain });
  input.onStage?.("signature");
  if (!(response?.signedTransaction instanceof Uint8Array)) throw new Error("invalid-wallet-response");
  const signed = Uint8Array.from(response.signedTransaction);
  await validateWalletSignature(original, signed, selectedWallet);
  return signed;
}
