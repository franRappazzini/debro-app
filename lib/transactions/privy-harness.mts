import { signApprovedPrivyTransaction } from "./privy-signing.mts";
import { decodeV0Transaction } from "./wire.mts";

export const compatibilityProgram = "SysvarC1ock11111111111111111111111111111111";
const profiles = ["two-empty", "two-presigned", "three-empty", "three-presigned"] as const;
export type CompatibilityProfile = typeof profiles[number];

export function isCompatibilityProfile(value: unknown): value is CompatibilityProfile {
  return profiles.some(profile => profile === value);
}

type Stage = "preparing" | "validating" | "requesting" | "signature" | "verifying";
type Failure = "session" | "unavailable" | "rateLimited" | "expired" | "cancelled" | "refresh";
export type HarnessResult =
  | { kind: "working"; stage: Stage }
  | { kind: "failed"; stage: Stage; reason?: Failure }
  | { kind: "verified" };

export class HarnessFailure extends Error {
  readonly reason: Failure;

  constructor(reason: Failure) {
    super(reason);
    this.reason = reason;
  }
}

function isCancellation(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? error.code : undefined;
  const message = "message" in error ? error.message : undefined;
  return code === 4001 || code === "ACTION_REJECTED" || code === "user_rejected" ||
    code === "user_rejected_request" || (typeof message === "string" &&
      /^(User rejected (the )?request\.?|User exited the modal before submitting the transaction)$/iu.test(message));
}

function reviewPacket(packet: unknown, wallet: string, profile: CompatibilityProfile, now: number) {
  if (!packet || typeof packet !== "object" ||
      !("transaction" in packet) || typeof packet.transaction !== "string" ||
      !("messageCommitment" in packet) || typeof packet.messageCommitment !== "string" ||
      !/^[0-9a-f]{64}$/u.test(packet.messageCommitment) ||
      !("challenge" in packet) || typeof packet.challenge !== "string" || !/^[0-9a-f]{64}$/u.test(packet.challenge) ||
      !("expiresAt" in packet) || typeof packet.expiresAt !== "number" || !Number.isSafeInteger(packet.expiresAt)) {
    throw new Error("invalid-harness-packet");
  }
  if (packet.expiresAt <= now) throw new HarnessFailure("expired");
  const { message, signers, slots } = decodeV0Transaction(packet.transaction);
  const walletIndex = profile.startsWith("three-") ? 2 : 1;
  const [instruction] = message.instructions;
  if (signers.length !== walletIndex + 1 || signers[walletIndex] !== wallet ||
      message.header.numReadonlySignerAccounts !== 1 || message.header.numReadonlyNonSignerAccounts !== 1 ||
      message.staticAccounts.length !== signers.length + 1 || message.staticAccounts.at(-1) !== compatibilityProgram ||
      message.addressTableLookups?.length || message.instructions.length !== 1 ||
      instruction.programAddressIndex !== signers.length || instruction.data?.length ||
      instruction.accountIndices?.length !== 1 || instruction.accountIndices[0] !== walletIndex ||
      slots.some((slot, index) => slot.some(Boolean) !== (index < walletIndex && profile.endsWith("-presigned")))) {
    throw new Error("unexpected-harness-packet");
  }
  return { transaction: packet.transaction, expiresAt: packet.expiresAt, challenge: packet.challenge,
    messageCommitment: packet.messageCommitment, expected: { signers, feePayer: signers[0], recentBlockhash: message.lifetimeToken } };
}

export async function runSigningHarness({ userId, wallet, profile, request, report, now = Date.now }: {
  userId: string;
  wallet: Parameters<typeof signApprovedPrivyTransaction>[0]["wallet"];
  profile: CompatibilityProfile;
  request: (body: object) => Promise<unknown>;
  report: (result: HarnessResult) => void;
  now?: () => number;
}) {
  let stage: Stage = "preparing";
  function progress(next: Stage) {
    stage = next;
    report({ kind: "working", stage });
  }

  progress("preparing");
  try {
    const response = await request({ action: "prepare", wallet: wallet.address, profile });
    progress("validating");
    const { transaction, expiresAt, challenge, expected, messageCommitment } = reviewPacket(response, wallet.address, profile, now());
    const chain = "solana:mainnet";
    const signed = await signApprovedPrivyTransaction({
      authenticatedUserId: userId, verifiedAssociatedAddresses: [wallet.address], selectedAddress: wallet.address,
      wallet: { ...wallet, signTransaction: input => {
        if (now() >= expiresAt) throw new HarnessFailure("expired");
        return wallet.signTransaction(input);
      } },
      chain, encodedTransaction: transaction, expected, onStage: progress,
      approval: { userId, wallet: wallet.address, chain, messageCommitment },
    });
    progress("verifying");
    if (now() >= expiresAt) throw new HarnessFailure("expired");
    const result = await request({ action: "verify", wallet: wallet.address, transaction, expiresAt, challenge,
      signedTransaction: btoa(String.fromCharCode(...signed)) });
    if (!result || typeof result !== "object" || !("verified" in result) || result.verified !== true) {
      throw new Error("unexpected-harness-verification");
    }
    report({ kind: "verified" });
  } catch (error) {
    const reason = error instanceof HarnessFailure ? error.reason : isCancellation(error) ? "cancelled" : undefined;
    report({ kind: "failed", stage, ...(reason ? { reason } : {}) });
  }
}
