import { createHmac, generateKeyPairSync, randomBytes, sign, timingSafeEqual } from "node:crypto";
import { address, getBase58Decoder, getCompiledTransactionMessageEncoder } from "@solana/kit";
import type { Identity } from "../auth/identity.mts";
import { decodeTransactionBase64, inspectV0Transaction, validateWalletSignature } from "./wire.mts";

const base58 = getBase58Decoder();
const profiles = ["two-empty", "two-presigned", "three-empty", "three-presigned"] as const;
type Profile = typeof profiles[number];

export function isCompatibilityProfile(value: unknown): value is Profile {
  return profiles.some(profile => profile === value);
}

function providerKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const bytes = publicKey.export({ type: "spki", format: "der" });
  return { address: address(base58.decode(bytes.subarray(-32))), privateKey };
}

function proof(secret: string, identity: Identity, wallet: string, transaction: string, expiresAt: number) {
  return createHmac("sha256", secret).update(JSON.stringify([
    "debro-privy-compatibility-v1", identity.userId, identity.sessionId, wallet, transaction, expiresAt,
  ])).digest();
}

export async function createCompatibilityPacket(secret: string, identity: Identity, wallet: string, profile: Profile, now: number) {
  const expiresAt = Math.min(now + 120_000, identity.expiresAt * 1000);
  if (expiresAt <= now) throw new Error("expired-compatibility-session");
  const providers = Array.from({ length: profile.startsWith("three-") ? 2 : 1 }, providerKey);
  const signers = [...providers.map(provider => provider.address), address(wallet)];
  // Random blockhash, random nonexistent program, and no transfer or nonce instruction.
  const recentBlockhash = base58.decode(randomBytes(32));
  const message = getCompiledTransactionMessageEncoder().encode({
    version: 0, lifetimeToken: recentBlockhash, staticAccounts: [...signers, providerKey().address],
    header: { numSignerAccounts: signers.length, numReadonlySignerAccounts: 1, numReadonlyNonSignerAccounts: 1 },
    instructions: [{ programAddressIndex: signers.length, accountIndices: [signers.length - 1] }],
  });
  const slots = providers.map(provider => profile.endsWith("-presigned")
    ? sign(null, Uint8Array.from(message), provider.privateKey) : Buffer.alloc(64));
  const transaction = Buffer.concat([Buffer.from([signers.length]), ...slots, Buffer.alloc(64), Buffer.from(message)]).toString("base64");
  const expected = { signers, feePayer: signers[0], recentBlockhash };
  const { messageCommitment } = await inspectV0Transaction(transaction, expected);
  return { transaction, expiresAt, expected, messageCommitment,
    challenge: proof(secret, identity, wallet, transaction, expiresAt).toString("hex") };
}

export async function verifyCompatibilityPacket(secret: string, identity: Identity, wallet: string,
  packet: { transaction: string; signedTransaction: string; expiresAt: number; challenge: string }, now: number) {
  if (!Number.isSafeInteger(packet.expiresAt) || packet.expiresAt <= now || identity.expiresAt * 1000 <= now ||
      typeof packet.challenge !== "string" || !/^[0-9a-f]{64}$/u.test(packet.challenge) ||
      typeof packet.transaction !== "string" || packet.transaction.length > 1644 ||
      !timingSafeEqual(Buffer.from(packet.challenge, "hex"), proof(secret, identity, wallet, packet.transaction, packet.expiresAt))) {
    throw new Error("invalid-compatibility-challenge");
  }
  await validateWalletSignature(decodeTransactionBase64(packet.transaction),
    decodeTransactionBase64(packet.signedTransaction), wallet);
}
