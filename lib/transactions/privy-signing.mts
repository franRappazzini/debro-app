import type { ConnectedStandardSolanaWallet, useSignTransaction } from "@privy-io/react-auth/solana";
import { compareSigningPackets, type SigningComparison } from "./signing-comparison.mts";
import { assertWalletEligible } from "./wallet.mts";
import { attachWalletSignature, decodeTransactionBase64, decodeV0Transaction, verifySlot, type WireExpectations } from "./wire.mts";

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
    embedded: boolean; timeoutMs?: number; expiresAt?: number; signal?: AbortSignal;
  }): PrivySigningWallet {
  return { address: wallet.address, standardWallet: wallet.standardWallet, async signTransaction(input) {
    const { signal, embedded } = options;
    const timeoutMs = options.timeoutMs === undefined ? undefined
      : Math.min(options.timeoutMs, (options.expiresAt ?? Infinity) - Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort = () => {};
    try {
      if (signal?.aborted) throw new PrivySigningFailure("unmounted");
      if (timeoutMs !== undefined && timeoutMs <= 0) throw new PrivySigningFailure("timeout");
      const stopped = new Promise<never>((_, reject) => {
        abort = () => reject(new PrivySigningFailure("unmounted"));
        signal?.addEventListener("abort", abort, { once: true });
        if (timeoutMs !== undefined) timer = setTimeout(() => reject(new PrivySigningFailure("timeout")), timeoutMs);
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
  readonly executionMode?: "managed" | "build";
  readonly expected: WireExpectations;
  readonly approval: MessageApproval | null;
  readonly onMismatch?: (comparison: SigningComparison) => void;
  readonly onStage?: (stage: "requesting" | "signature", detail?: {
    responseKind: "transaction" | "signature" | "invalid"; byteLength: number | null;
  }) => void;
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
  const decoded = decodeV0Transaction(encodedTransaction);
  const signers = decoded.signers;
  const messageHash = new Uint8Array(await crypto.subtle.digest("SHA-256", decoded.messageBytes));
  const messageCommitment = Array.from(messageHash, byte => byte.toString(16).padStart(2, "0")).join("");
  if (signers[0] !== expected.feePayer || signers.length !== expected.signers.length ||
      signers.some((signer, index) => signer !== expected.signers[index]) ||
      decoded.message.lifetimeToken !== expected.recentBlockhash) {
    throw new Error("unapproved-transaction-message");
  }
  if (messageCommitment !== approvedCommitment) throw new Error("unapproved-transaction-message");
  if (!signers.some(signer => signer === selectedWallet) || wallet.address !== selectedWallet) {
    throw new Error("unexpected-wallet-signer");
  }

  const original = decodeTransactionBase64(encodedTransaction);
  input.onStage?.("requesting");
  const response = await wallet.signTransaction({ transaction: original.slice(), chain });
  const responseBytes = response?.signedTransaction;
  const validBytes = responseBytes instanceof Uint8Array;
  input.onStage?.("signature", {
    responseKind: !validBytes ? "invalid" : responseBytes.byteLength === 64 ? "signature" : "transaction",
    byteLength: validBytes ? responseBytes.byteLength : null,
  });
  if (!validBytes) throw new Error("invalid-wallet-response");
  const bytes = Uint8Array.from(responseBytes);
  if (input.executionMode === "build") {
    // The server verifies the complete returned packet, including resolved
    // account permissions and wallet assertions, before it can dispatch.
    if (chain !== "solana:mainnet" || bytes.byteLength <= 64 || bytes.byteLength > 1232) {
      throw new Error("invalid-wallet-response");
    }
    return bytes;
  }
  if (bytes.byteLength === 64) {
    // Raw signature: attach it to the exact approved packet and verify it.
    const signed = attachWalletSignature(original, bytes, selectedWallet);
    const parsed = decodeV0Transaction(btoa(String.fromCharCode(...signed)));
    const index = parsed.signers.findIndex(signer => signer === selectedWallet);
    await verifySlot(parsed.signers[index], parsed.slots[index], parsed.messageBytes);
    return signed;
  }
  // Full transaction: the wallet's message must be byte-identical to the
  // approved message because its signature covers those exact bytes. Keep the
  // original packet's other signature slots; only the wallet's verified
  // signature is taken from the response. This preserves sponsor signatures
  // even when a wallet re-encodes or clears slots it does not own.
  const before = decodeV0Transaction(encodedTransaction);
  const after = decodeV0Transaction(btoa(String.fromCharCode(...bytes)));
  const sameMessage = before.messageBytes.length === after.messageBytes.length &&
    before.messageBytes.every((byte, index) => byte === after.messageBytes[index]);
  if (!sameMessage) {
    // Keep diagnostics outside the signing decision, including crypto and reporting failures.
    const report = input.onMismatch;
    if (report) {
      void Promise.resolve().then(() => compareSigningPackets(before, after, selectedWallet, wallet.standardWallet))
        .then(report).catch(() => undefined);
    }
    throw new Error("changed-transaction-message");
  }
  const walletIndex = before.signers.findIndex(signer => signer === selectedWallet);
  if (walletIndex < 0 || before.signers.filter(signer => signer === selectedWallet).length !== 1) {
    throw new Error("unexpected-wallet-signer");
  }
  const walletSlot = after.slots[walletIndex];
  if (!walletSlot.some(Boolean)) throw new Error("missing-wallet-signature");
  await verifySlot(after.signers[walletIndex], walletSlot, after.messageBytes);
  return attachWalletSignature(original, Uint8Array.from(walletSlot), selectedWallet);
}
