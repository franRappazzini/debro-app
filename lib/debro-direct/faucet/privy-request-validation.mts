/**
 * Independent, byte-exact validation of the compiled faucet payout that reaches
 * the Privy signer. This module deliberately reuses the repository's authoritative
 * instruction builder and fixed amounts; it does not define a second policy for
 * mints, destinations or transfer sizes.
 *
 * It is pure: no environment access, network call, key creation or database write.
 */

import { createPublicKey, verify } from "node:crypto";
import { findAssociatedTokenPda } from "@solana-program/token";
import {
  TRANSACTION_SIZE_LIMIT, address, appendTransactionMessageInstructions,
  blockhash, compileTransactionMessage, createTransactionMessage,
  getCompiledTransactionMessageCodec, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { base58Decode, isValidSolanaAddress } from "../address.mts";
import { DIRECT_DEVNET_GENESIS_HASH } from "../config.mts";
import {
  atomsToDisplay, FAUCET_DECIMALS, FAUCET_DISTRIBUTOR_ADDRESS, FAUCET_TOKEN_PROGRAM, FAUCET_TOKENS,
} from "./amounts.mts";
import {
  buildFaucetPayoutInstructions, type FaucetPayoutTransferMetadata,
} from "./payout-instructions.mts";
import type { FaucetPayoutSigningRequest } from "./payout-transaction.mts";

const signatureLength = 64;
const signatureSlotOffset = 1 + signatureLength;
const u64Max = (BigInt(1) << BigInt(64)) - BigInt(1);
const messageCodec = getCompiledTransactionMessageCodec();

export type FaucetSigningValidationCode =
  | "invalid-request"
  | "invalid-distributor"
  | "incorrect-network"
  | "invalid-lifetime"
  | "invalid-transaction"
  | "invalid-response"
  | "invalid-signature"
  | "setup-verification-failed"
  | "privy-denied"
  | "privy-unavailable";

export class FaucetSigningValidationError extends Error {
  readonly code: FaucetSigningValidationCode;

  constructor(code: FaucetSigningValidationCode) {
    super(`Privy faucet signing rejected: ${code}`);
    this.name = "FaucetSigningValidationError";
    this.code = code;
  }
}

function fail(code: FaucetSigningValidationCode): never {
  throw new FaucetSigningValidationError(code);
}

function parseU64(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/u.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= u64Max ? parsed : null;
}

function isTransferMetadata(value: unknown): value is FaucetPayoutTransferMetadata {
  if (value === null || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.symbol === "string" && typeof item.mint === "string" &&
    typeof item.source === "string" && typeof item.destination === "string" &&
    typeof item.atoms === "string" && typeof item.amount === "string" &&
    typeof item.decimals === "number";
}

/**
 * Recompile the exact transaction that the approved payout construction produces.
 * Any caller-supplied instruction, amount, mint, destination, signer, fee payer or
 * blockhash that is not in this compilation changes the bytes and is rejected by
 * the caller's byte comparison.
 */
export async function compileValidatedFaucetMessage(request: FaucetPayoutSigningRequest): Promise<Buffer> {
  const expiry = parseU64(request.lastValidBlockHeight);
  if (expiry === null || expiry === BigInt(0)) fail("invalid-lifetime");
  const lifetime = { blockhash: blockhash(request.blockhash), lastValidBlockHeight: expiry };

  const withPayer = setTransactionMessageFeePayer(
    address(request.distributor), createTransactionMessage({ version: "legacy" }),
  );
  const compiled = compileTransactionMessage(appendTransactionMessageInstructions(
    (await buildFaucetPayoutInstructions({
      distributor: request.distributor,
      recipient: request.recipient,
      tokenProgram: FAUCET_TOKEN_PROGRAM,
      sourceAccounts: request.transfers.map((transfer) => ({
        mint: transfer.mint, address: transfer.source, owner: request.distributor,
        balance: BigInt(transfer.atoms), exists: true,
      })),
      recipientAccounts: request.transfers.map((transfer) => ({
        mint: transfer.mint, address: transfer.destination,
        exists: !request.recipientAtasToCreate.includes(transfer.destination),
      })),
    })).instructions,
    setTransactionMessageLifetimeUsingBlockhash(lifetime, withPayer),
  ));
  if (compiled.version !== "legacy" || compiled.header.numSignerAccounts !== 1 ||
      compiled.header.numReadonlySignerAccounts !== 0 ||
      compiled.staticAccounts[0] !== request.distributor ||
      compiled.lifetimeToken !== request.blockhash) fail("invalid-transaction");
  return Buffer.from(messageCodec.encode(compiled));
}

/** Validate request shape and every security-relevant field before any API call. */
export async function validateFaucetSigningRequest(
  request: FaucetPayoutSigningRequest,
  expectedDistributor: string,
): Promise<Buffer> {
  if (request === null || typeof request !== "object") fail("invalid-request");
  if (request.distributor !== expectedDistributor || request.distributor !== FAUCET_DISTRIBUTOR_ADDRESS ||
      !isValidSolanaAddress(request.distributor) || request.distributor === request.recipient) {
    fail("invalid-distributor");
  }
  if (request.genesisHash !== DIRECT_DEVNET_GENESIS_HASH || !isValidSolanaAddress(request.recipient)) {
    fail("incorrect-network");
  }
  if (!isValidSolanaAddress(request.blockhash)) fail("invalid-lifetime");
  if (!Array.isArray(request.transfers) || request.transfers.length !== FAUCET_TOKENS.length ||
      !request.transfers.every(isTransferMetadata) || !Array.isArray(request.recipientAtasToCreate) ||
      !request.recipientAtasToCreate.every((ata) => typeof ata === "string" && isValidSolanaAddress(ata))) {
    fail("invalid-transaction");
  }

  // One canonical source per token, derived locally from the pinned distributor.
  const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
  for (const token of FAUCET_TOKENS) {
    const matches = request.transfers.filter((transfer) => transfer.mint === token.mint);
    if (matches.length !== 1) fail("invalid-transaction");
    const transfer = matches[0]!;
    if (transfer.symbol !== token.symbol || transfer.atoms !== token.perClaimAtoms.toString() ||
        transfer.decimals !== FAUCET_DECIMALS || transfer.amount !== atomsToDisplay(token.perClaimAtoms)) {
      fail("invalid-transaction");
    }
    const [source] = await findAssociatedTokenPda({
      owner: address(request.distributor), tokenProgram, mint: address(token.mint),
    });
    const [destination] = await findAssociatedTokenPda({
      owner: address(request.recipient), tokenProgram, mint: address(token.mint),
    });
    if (transfer.source !== source || transfer.destination !== destination) fail("invalid-transaction");
  }

  if (request.messageBytes instanceof Uint8Array === false) fail("invalid-transaction");
  const expected = await compileValidatedFaucetMessage(request);
  if (expected.length > TRANSACTION_SIZE_LIMIT - signatureSlotOffset ||
      !Buffer.from(request.messageBytes).equals(expected)) fail("invalid-transaction");
  return expected;
}

/** Legacy wire with exactly one empty signature slot. Never broadcast here. */
export function buildUnsignedFaucetWire(messageBytes: Uint8Array): Uint8Array {
  if (!(messageBytes instanceof Uint8Array)) fail("invalid-transaction");
  return Uint8Array.from(Buffer.concat([Buffer.of(1), Buffer.alloc(signatureLength), Buffer.from(messageBytes)]));
}

function decodeStrictBase64(value: unknown): Buffer | null {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) return null;
  const bytes = Buffer.from(value, "base64");
  return bytes.toString("base64") === value ? bytes : null;
}

function distributorPublicKey(distributorAddress: string) {
  const raw = base58Decode(distributorAddress);
  if (!raw || raw.length !== 32) fail("invalid-distributor");
  return createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(raw).toString("base64url") },
    format: "jwk",
  });
}

export function verifyDistributorEd25519Signature(
  message: Uint8Array, signature: Uint8Array, distributorAddress: string,
): boolean {
  if (!(message instanceof Uint8Array) || !(signature instanceof Uint8Array) || signature.length !== signatureLength) {
    return false;
  }
  try {
    return verify(null, Buffer.from(message), distributorPublicKey(distributorAddress), Buffer.from(signature));
  } catch {
    return false;
  }
}

/**
 * Decode Privy's signed transaction response, prove the compiled message is
 * byte-for-byte unchanged, prove there is exactly one signature slot, then
 * return only the distributor's Ed25519 signature.
 */
export function extractDistributorSignature(
  response: unknown, expectedMessage: Uint8Array, distributorAddress: string,
): Uint8Array {
  if (response === null || typeof response !== "object") fail("invalid-response");
  const body = response as Record<string, unknown>;
  if (body.encoding !== "base64" || !("signed_transaction" in body)) fail("invalid-response");
  const wire = decodeStrictBase64(body.signed_transaction);
  if (!wire || wire.length !== signatureSlotOffset + expectedMessage.length ||
      wire[0] !== 1) fail("invalid-response");
  const signature = wire.subarray(1, signatureSlotOffset);
  if (!wire.subarray(signatureSlotOffset).equals(Buffer.from(expectedMessage))) fail("invalid-response");
  if (!verifyDistributorEd25519Signature(expectedMessage, signature, distributorAddress)) fail("invalid-signature");
  return Uint8Array.from(signature);
}
