/**
 * Server-only Devnet keypair signer for the isolated Dev3 faucet.
 *
 * The Human Owner provisions one Vercel Preview secret containing a base64
 * Solana CLI keypair JSON (64 bytes: 32-byte seed followed by 32-byte public
 * key). This module decodes it locally, proves the derived public address is
 * the pinned distributor, and only ever returns the 64-byte Ed25519 signature
 * for a message already validated by `validateFaucetSigningRequest()`.
 *
 * There is no Privy policy/quorum, wallet lookup, key export, broadcast or
 * user token here. Both the raw encoded value and the private key handle stay
 * server-side: they are never returned, serialized, logged or sent to a client.
 */

import "server-only";

import { createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import { base58Encode } from "../address.mts";
import { FAUCET_DISTRIBUTOR_ADDRESS } from "./amounts.mts";
import type { FaucetPayoutSigner, FaucetPayoutSigningRequest } from "./payout-transaction.mts";
import {
  FaucetSigningValidationError, validateFaucetSigningRequest, verifyDistributorEd25519Signature,
} from "./privy-request-validation.mts";

export const DEVNET_KEYPAIR_ENV_NAME = "DEBRO_DIRECT_FAUCET_DEVNET_KEYPAIR_B64";

export type DevnetKeypairFailureReason =
  | "environment-invalid"
  | "keypair-missing"
  | "keypair-invalid"
  | "keypair-address-mismatch";

export interface DevnetKeypairSignerConfig {
  /** Opaque key handle; never serialized, returned to callers or logged. */
  readonly privateKey: KeyObject;
}

export type DevnetKeypairResult =
  | { readonly ok: true; readonly config: DevnetKeypairSignerConfig }
  | { readonly ok: false; readonly reason: DevnetKeypairFailureReason };

const signatureLength = 64;
const seedLength = 32;
const publicKeyLength = 32;
const keypairByteLength = seedLength + publicKeyLength;
const maxEncodedLength = 2048;
// PKCS#8 DER prefix for an Ed25519 private key built from a raw 32-byte seed.
const ed25519SeedPrefix = Buffer.from("302e020100300506032b657004220420", "hex");
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/u;

function fail(reason: DevnetKeypairFailureReason): DevnetKeypairResult {
  return { ok: false, reason };
}

/** Strict base64: canonical round-trip, no whitespace, no unbounded input. */
function decodeStrictBase64(value: unknown): Buffer | null {
  if (typeof value !== "string" || value.length === 0 || value.length > maxEncodedLength ||
      value.length % 4 !== 0 || !base64Pattern.test(value)) return null;
  const bytes = Buffer.from(value, "base64");
  return bytes.toString("base64") === value ? bytes : null;
}

/**
 * Decode a Solana CLI keypair JSON without ever exposing the secret bytes. Any
 * malformed input or a keypair that is not the pinned distributor fails closed.
 */
export function decodeDevnetKeypair(encoded: unknown): DevnetKeypairResult {
  const bytes = decodeStrictBase64(encoded);
  if (!bytes) return fail("keypair-invalid");

  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    return fail("keypair-invalid");
  }
  if (!Array.isArray(parsed) || parsed.length !== keypairByteLength ||
      !parsed.every((byte) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    return fail("keypair-invalid");
  }

  const seed = Buffer.from(parsed.slice(0, seedLength) as number[]);
  const suppliedPublicKey = Buffer.from(parsed.slice(seedLength) as number[]);
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({
      key: Buffer.concat([ed25519SeedPrefix, seed]), format: "der", type: "pkcs8",
    });
  } catch {
    return fail("keypair-invalid");
  }
  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") {
    return fail("keypair-invalid");
  }

  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const derivedPublicKey = spki.subarray(spki.length - publicKeyLength);
  if (!derivedPublicKey.equals(suppliedPublicKey) ||
      base58Encode(derivedPublicKey) !== FAUCET_DISTRIBUTOR_ADDRESS) {
    return fail("keypair-address-mismatch");
  }
  return { ok: true, config: { privateKey } };
}

/**
 * Provisioning and activation stay separate. This gate ensures the signer can
 * only exist in a Vercel Preview deployment of `dev3`; `evaluateFaucetEnv()`
 * independently requires the Owner approval and enabled flags before a claim.
 */
export function readDevnetKeypairSignerConfig(
  env: Record<string, string | undefined>,
): DevnetKeypairResult {
  if (env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "dev3") {
    return fail("environment-invalid");
  }
  const encoded = env[DEVNET_KEYPAIR_ENV_NAME];
  if (encoded === undefined || encoded === "") return fail("keypair-missing");
  return decodeDevnetKeypair(encoded);
}

/** Build the minimal adapter; the private key never leaves this closure. */
export function createDevnetKeypairFaucetSigner(privateKey: KeyObject): FaucetPayoutSigner {
  return Object.freeze({
    async signFaucetPayout(request: FaucetPayoutSigningRequest): Promise<Uint8Array> {
      const message = await validateFaucetSigningRequest(request, FAUCET_DISTRIBUTOR_ADDRESS);
      let signature: Buffer;
      try {
        signature = sign(null, message, privateKey);
      } catch {
        throw new FaucetSigningValidationError("signing-failed");
      }
      if (signature.length !== signatureLength ||
          !verifyDistributorEd25519Signature(message, signature, FAUCET_DISTRIBUTOR_ADDRESS)) {
        throw new FaucetSigningValidationError("invalid-signature");
      }
      return Uint8Array.from(signature);
    },
  });
}

/** Server-only signer entry point used by the faucet reservation pipeline. */
export function getDevnetKeypairSigner(
  env: Record<string, string | undefined> = process.env,
): FaucetPayoutSigner | null {
  const result = readDevnetKeypairSignerConfig(env);
  return result.ok ? createDevnetKeypairFaucetSigner(result.config.privateKey) : null;
}
