/**
 * Server-only Privy Solana server-wallet adapter for the Devnet faucet.
 *
 * Privy is used exclusively for `signTransaction` (no broadcast). DeBro builds
 * and re-validates the exact compiled payout, sends it to Privy as a legacy wire
 * with one empty signature slot, proves the returned wire is byte-for-byte the
 * same message with exactly one signature, and returns only the distributor's
 * 64-byte Ed25519 signature to the existing pipeline.
 *
 * No `signMessage`, `signAndSendTransaction`, key export, wallet creation or
 * policy mutation is performed here. No user token is used as signing authority.
 */

import "server-only";

import { createHash } from "node:crypto";
import type { PrivyFaucetSignerConfig } from "./privy-signer-config.mts";
import {
  buildExpectedPrivyFaucetPolicy, verifyExpectedPrivyPolicy,
  type ExpectedPrivyFaucetPolicy,
} from "./privy-policy.mts";
import {
  buildUnsignedFaucetWire, extractDistributorSignature, FaucetSigningValidationError,
  validateFaucetSigningRequest,
} from "./privy-request-validation.mts";
import type { FaucetPayoutSigner, FaucetPayoutSigningRequest } from "./payout-transaction.mts";

export interface PrivyWalletSnapshot {
  readonly address: string;
  readonly chain_type: string;
  readonly owner_id: string | null;
  readonly policy_ids: readonly string[];
  readonly additional_signers: readonly {
    readonly signer_id: string;
    readonly override_policy_ids?: unknown;
  }[];
  readonly exported_at?: number | null;
  readonly imported_at?: number | null;
  readonly archived_at?: number | null;
  readonly authorization_threshold?: number;
}

export interface PrivySolanaSignTransactionInput {
  readonly transaction: Uint8Array | string;
  readonly authorization_context?: { readonly authorization_private_keys?: readonly string[] };
  readonly idempotency_key?: string;
  readonly request_expiry?: number;
}

export interface PrivyFaucetSignerClient {
  wallets(): {
    get(walletId: string): Promise<PrivyWalletSnapshot>;
    solana(): {
      signTransaction(
        walletId: string, input: PrivySolanaSignTransactionInput,
      ): Promise<{ readonly encoding: string; readonly signed_transaction: string }>;
    };
  };
  policies(): { get(policyId: string): Promise<unknown> };
}

function reject(code: ConstructorParameters<typeof FaucetSigningValidationError>[0]): never {
  throw new FaucetSigningValidationError(code);
}

function isPrivyDenial(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; status?: unknown; code?: unknown; message?: unknown };
  return candidate.name === "PermissionDeniedError" || candidate.status === 403 ||
    (typeof candidate.message === "string" && /policy|not authorized|forbidden|permission/i.test(candidate.message));
}

function isPrivyUnavailable(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return candidate.name === "APIConnectionTimeoutError" || candidate.name === "APIConnectionError" ||
    candidate.name === "InternalServerError" || candidate.code === "ETIMEDOUT";
}

/**
 * Verify that live Privy state still matches the reviewed, Owner-controlled
 * configuration. This is defence in depth: DeBro's byte-exact validator remains
 * the authority on what the payout may be.
 */
async function verifySigningSetup(
  client: PrivyFaucetSignerClient, config: PrivyFaucetSignerConfig, expected: ExpectedPrivyFaucetPolicy,
): Promise<void> {
  let wallet: PrivyWalletSnapshot;
  let policy: unknown;
  try {
    wallet = await client.wallets().get(config.walletId);
    policy = await client.policies().get(config.policyId);
  } catch {
    reject("privy-unavailable");
  }
  if (wallet === null || typeof wallet !== "object" || policy === null || typeof policy !== "object") {
    reject("setup-verification-failed");
  }
  const runtimeSigner = wallet.additional_signers?.find((signer) => signer.signer_id === config.signerKeyQuorumId);
  const override = runtimeSigner?.override_policy_ids;
  const overrideValid = override === undefined || override === null ||
    (Array.isArray(override) && override.length === 1 && override[0] === config.policyId);
  if (wallet.address !== config.expectedDistributor || wallet.chain_type !== "solana" ||
      wallet.owner_id !== config.ownerKeyQuorumId ||
      !Array.isArray(wallet.policy_ids) || wallet.policy_ids.length !== 1 ||
      wallet.policy_ids[0] !== config.policyId ||
      !runtimeSigner || !overrideValid ||
      wallet.exported_at !== null && wallet.exported_at !== undefined ||
      wallet.imported_at !== null && wallet.imported_at !== undefined ||
      (wallet.archived_at !== null && wallet.archived_at !== undefined)) {
    reject("setup-verification-failed");
  }
  if (!verifyExpectedPrivyPolicy(policy, config.ownerKeyQuorumId, expected)) reject("setup-verification-failed");
}

/** Build the adapter. The caller supplies the configured PrivyClient instance. */
export function createPrivyFaucetPayoutSigner(
  config: PrivyFaucetSignerConfig, client: PrivyFaucetSignerClient,
): FaucetPayoutSigner {
  let expectedPolicy: Promise<ExpectedPrivyFaucetPolicy> | undefined;
  const policy = () => expectedPolicy ??= buildExpectedPrivyFaucetPolicy();

  return Object.freeze({
    async signFaucetPayout(request: FaucetPayoutSigningRequest): Promise<Uint8Array> {
      const message = await validateFaucetSigningRequest(request, config.expectedDistributor);
      await verifySigningSetup(client, config, await policy());

      const transaction = buildUnsignedFaucetWire(message);
      const messageHash = createHash("sha256").update(message).digest("hex");
      const idempotencyKey = createHash("sha256")
        .update(`${config.walletId}:${messageHash}`).digest("hex");
      let response: { readonly encoding: string; readonly signed_transaction: string };
      try {
        response = await client.wallets().solana().signTransaction(config.walletId, {
          transaction,
          authorization_context: { authorization_private_keys: [config.authorizationPrivateKey] },
          idempotency_key: idempotencyKey,
          request_expiry: Date.now() + 30_000,
        });
      } catch (error) {
        reject(isPrivyDenial(error) ? "privy-denied" : isPrivyUnavailable(error) ? "privy-unavailable" : "setup-verification-failed");
      }
      return extractDistributorSignature(response, message, config.expectedDistributor);
    },
  });
}
