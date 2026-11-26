/**
 * Server-only configuration for the Privy-managed Solana faucet signer.
 *
 * This module never creates a wallet, key or policy, never calls the network and
 * never reads a Privy user token. It only parses and validates the minimum
 * server-side configuration needed to *attempt* a sign-only integration. Every
 * failure is a typed reason; no secret value is ever returned or logged.
 */

import "server-only";

import { createPrivateKey } from "node:crypto";
import { isValidSolanaAddress } from "../address.mts";
import {
  FAUCET_DISTRIBUTOR_ADDRESS,
  LEGACY_DISTRIBUTOR_ADDRESS,
  OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS,
  isAllowedDistributor,
} from "./amounts.mts";

export const PRIVY_SIGNER_ENV_NAMES = [
  "DEBRO_DIRECT_FAUCET_PRIVY_WALLET_ID",
  "DEBRO_DIRECT_FAUCET_PRIVY_APP_ID",
  "DEBRO_DIRECT_FAUCET_PRIVY_APP_SECRET",
  "DEBRO_DIRECT_FAUCET_PRIVY_AUTHORIZATION_PRIVATE_KEY",
  "DEBRO_DIRECT_FAUCET_PRIVY_POLICY_ID",
  "DEBRO_DIRECT_FAUCET_PRIVY_OWNER_KEY_QUORUM_ID",
  "DEBRO_DIRECT_FAUCET_PRIVY_SIGNER_KEY_QUORUM_ID",
  "DEBRO_DIRECT_FAUCET_PRIVY_NETWORK",
] as const;

export const PRIVY_DEVNET_CAIP2 = "solana:devnet";

export type PrivySignerConfigFailureReason =
  | "wallet-id-missing"
  | "app-credentials-missing"
  | "authorization-missing"
  | "authorization-invalid"
  | "policy-id-missing"
  | "owner-quorum-missing"
  | "signer-quorum-missing"
  | "identifier-invalid"
  | "network-invalid"
  | "distributor-not-approved";

export interface PrivyFaucetSignerConfig {
  readonly walletId: string;
  readonly appId: string;
  readonly appSecret: string;
  /** Base64 PKCS#8 P-256 key. Never a Privy user JWT or a Solana private key. */
  readonly authorizationPrivateKey: string;
  readonly policyId: string;
  readonly ownerKeyQuorumId: string;
  readonly signerKeyQuorumId: string;
  readonly network: typeof PRIVY_DEVNET_CAIP2;
  readonly expectedDistributor: string;
}

export type PrivySignerConfigResult =
  | { readonly ok: true; readonly config: PrivyFaucetSignerConfig }
  | { readonly ok: false; readonly reason: PrivySignerConfigFailureReason };

const identifierPattern = /^[A-Za-z0-9_-]{20,64}$/u;
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/u;

function readIdentifier(value: string | undefined): string | null {
  return typeof value === "string" && identifierPattern.test(value) ? value : null;
}

/**
 * A P-256 PKCS#8 key in base64. Parsing happens locally so an unusable or wrong
 * key fails closed before any request is sent. The key itself is never echoed.
 */
function isAuthorizationKey(value: string | undefined): value is string {
  if (typeof value !== "string" || value.length < 80 || value.length > 4096 || !base64Pattern.test(value)) {
    return false;
  }
  try {
    const key = createPrivateKey({ key: Buffer.from(value, "base64"), format: "der", type: "pkcs8" });
    return key.asymmetricKeyType === "ec" &&
      (key.asymmetricKeyDetails?.namedCurve === "prime256v1" || key.asymmetricKeyDetails?.namedCurve === "P-256");
  } catch {
    return false;
  }
}

/**
 * The public distributor address must be pinned in reviewed source, must match
 * the single authoritative distributor constant, and must be a genuinely new
 * wallet rather than the currently funded address.
 */
export function isOwnerApprovedDistributor(approved: string | null): boolean {
  return approved !== null &&
    isValidSolanaAddress(approved) &&
    approved !== LEGACY_DISTRIBUTOR_ADDRESS &&
    approved === FAUCET_DISTRIBUTOR_ADDRESS &&
    isAllowedDistributor(approved);
}

function fail(reason: PrivySignerConfigFailureReason): PrivySignerConfigResult {
  return { ok: false, reason };
}

/** Parse only. This function performs no network I/O and creates no Privy resource. */
export function readPrivySignerConfig(
  env: Record<string, string | undefined>,
): PrivySignerConfigResult {
  const walletId = readIdentifier(env.DEBRO_DIRECT_FAUCET_PRIVY_WALLET_ID);
  if (!walletId) return fail("wallet-id-missing");

  const appId = env.DEBRO_DIRECT_FAUCET_PRIVY_APP_ID;
  const appSecret = env.DEBRO_DIRECT_FAUCET_PRIVY_APP_SECRET;
  if (!appId || !appSecret) return fail("app-credentials-missing");

  if (!isAuthorizationKey(env.DEBRO_DIRECT_FAUCET_PRIVY_AUTHORIZATION_PRIVATE_KEY)) {
    return fail(env.DEBRO_DIRECT_FAUCET_PRIVY_AUTHORIZATION_PRIVATE_KEY ? "authorization-invalid" : "authorization-missing");
  }

  const policyId = readIdentifier(env.DEBRO_DIRECT_FAUCET_PRIVY_POLICY_ID);
  if (!policyId) return fail("policy-id-missing");
  const ownerKeyQuorumId = readIdentifier(env.DEBRO_DIRECT_FAUCET_PRIVY_OWNER_KEY_QUORUM_ID);
  if (!ownerKeyQuorumId) return fail("owner-quorum-missing");
  const signerKeyQuorumId = readIdentifier(env.DEBRO_DIRECT_FAUCET_PRIVY_SIGNER_KEY_QUORUM_ID);
  if (!signerKeyQuorumId) return fail("signer-quorum-missing");
  if (ownerKeyQuorumId === signerKeyQuorumId) return fail("identifier-invalid");

  if (env.DEBRO_DIRECT_FAUCET_PRIVY_NETWORK !== PRIVY_DEVNET_CAIP2) return fail("network-invalid");
  if (!isOwnerApprovedDistributor(OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS)) {
    return fail("distributor-not-approved");
  }

  return {
    ok: true,
    config: {
      walletId,
      appId,
      appSecret,
      authorizationPrivateKey: env.DEBRO_DIRECT_FAUCET_PRIVY_AUTHORIZATION_PRIVATE_KEY,
      policyId,
      ownerKeyQuorumId,
      signerKeyQuorumId,
      network: PRIVY_DEVNET_CAIP2,
      expectedDistributor: FAUCET_DISTRIBUTOR_ADDRESS,
    },
  };
}
