/**
 * Read-only Devnet preflight for the fixed faucet payout.
 *
 * Verifies the dedicated distributor's real on-chain mint and token accounts
 * and derives/validates the recipient associated token accounts, then feeds the
 * verified account data into the existing offline instruction builder. This
 * module never reads a private key, builds a signer, signs, sends, simulates,
 * writes to a database or changes the claim policy. Every failure collapses to
 * a typed, safe reason; no RPC error, address or configuration detail escapes.
 */

import "server-only";

import {
  getTokenAccount, getTokenAccountsStatus, InvalidAccountOwnerError, type TokenAccountBalance,
} from "@debro-direct/sdk";
import { address as sdkAddress } from "@debro-direct/solana-kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { address } from "@solana/kit";
import { base58Decode, isValidSolanaAddress } from "../address.mts";
import { isDevnetGenesisHash } from "../config.mts";
import { assertDevnetRpc } from "../read.mts";
import {
  FAUCET_DISTRIBUTOR_ADDRESS, FAUCET_ESTIMATED_FEE_LAMPORTS, FAUCET_SOL_LAMPORTS,
  FAUCET_SOL_RESERVE_LAMPORTS, FAUCET_TOKEN_PROGRAM, FAUCET_TOKENS,
  MIN_DISTRIBUTOR_LAMPORTS, isAllowedDistributor,
} from "./amounts.mts";
import type {
  FaucetObservedRecipientAccount, FaucetObservedSourceAccount,
} from "./inventory-rules.mts";
import {
  InvalidRecipientAccountError, readFaucetInventory, readFaucetRecipientAccounts, type VerifiedRecipientAccount,
} from "./inventory.mts";
import {
  buildFaucetPayoutInstructions, type FaucetPayoutInstructions,
  type FaucetSourceTokenAccount,
} from "./payout-instructions.mts";

export type { VerifiedRecipientAccount } from "./inventory.mts";

type PreflightRpc = ReturnType<typeof import("../read.mts").createDevnetRpc>;

/** The isolated, Owner-funded Devnet distributor. Public data only, never a key. */
export { FAUCET_DISTRIBUTOR_ADDRESS };

/** Standard SPL Token account allocation, used for the rent-exemption request. */
const TOKEN_ACCOUNT_SIZE = BigInt(165);

export { FAUCET_ESTIMATED_FEE_LAMPORTS };

export type FaucetPreflightFailureReason =
  | "incorrect-network"
  | "invalid-distributor"
  | "invalid-recipient"
  | "mint-verification-failed"
  | "invalid-token-program"
  | "source-account-missing"
  | "source-account-invalid"
  | "insufficient-token-balance"
  | "recipient-account-invalid"
  | "insufficient-sol"
  | "rpc-failure"
  | "payout-preparation-failed";

export interface VerifiedSourceAccount extends FaucetSourceTokenAccount {
  readonly programAddress: string;
  readonly state: number;
}

export interface FaucetPreflightReady {
  readonly status: "ready";
  readonly genesisHash: string;
  readonly distributor: string;
  readonly recipient: string;
  readonly sourceAccounts: readonly VerifiedSourceAccount[];
  readonly recipientAccounts: readonly VerifiedRecipientAccount[];
  readonly ataCreationRequired: boolean;
  readonly missingRecipientAtaCount: number;
  readonly rentExemptionLamports: string;
  readonly estimatedCostLamports: string;
  readonly distributorBalanceLamports: string;
  readonly payout: FaucetPayoutInstructions;
}

export interface FaucetPreflightUnavailable {
  readonly status: "unavailable";
  readonly reason: FaucetPreflightFailureReason;
}

export type FaucetPreflightResult = FaucetPreflightReady | FaucetPreflightUnavailable;

export interface FaucetPreflightInput {
  readonly rpc: PreflightRpc;
  readonly distributor: string;
  readonly recipient: string;
}

function unavailable(reason: FaucetPreflightFailureReason): FaucetPreflightUnavailable {
  return Object.freeze({ status: "unavailable", reason });
}

/** Reject malformed or inconsistent account data before it reaches the builder. */
function tokenAccountFacts(account: TokenAccountBalance): boolean {
  return (
    base58Decode(String(account.address))?.length === 32 &&
    isValidSolanaAddress(account.mint) &&
    isValidSolanaAddress(account.owner) &&
    typeof account.amount === "bigint" &&
    account.amount >= BigInt(0) &&
    account.state === 1
  );
}

/**
 * Perform the preflight. All RPC inputs are server-supplied; recipient token
 * account addresses and balances are derived and read from chain, never taken
 * from a caller. The only output on failure is a safe reason code.
 */
export async function preflightFaucetPayout(input: FaucetPreflightInput): Promise<FaucetPreflightResult> {
  const { rpc, distributor, recipient } = input;

  if (distributor !== FAUCET_DISTRIBUTOR_ADDRESS || !isAllowedDistributor(distributor)) {
    return unavailable("invalid-distributor");
  }
  if (!isValidSolanaAddress(recipient) || recipient === distributor) {
    return unavailable("invalid-recipient");
  }

  let genesisHash: string;
  try {
    genesisHash = await assertDevnetRpc(rpc);
  } catch {
    return unavailable("incorrect-network");
  }
  if (!isDevnetGenesisHash(genesisHash)) return unavailable("incorrect-network");

  // Existing inventory reader checks the genesis hash again, decodes both mint
  // accounts and validates their program, decimals, authority and supply.
  let inventory;
  try {
    inventory = await readFaucetInventory(rpc, distributor, recipient);
  } catch (error) {
    if (error instanceof InvalidAccountOwnerError) return unavailable("invalid-token-program");
    if (error instanceof InvalidRecipientAccountError) return unavailable(error.reason);
    return unavailable("rpc-failure");
  }
  if (!inventory.mintsVerified) return unavailable("mint-verification-failed");
  if (inventory.genesisHash !== genesisHash) return unavailable("incorrect-network");

  const sdkMints = FAUCET_TOKENS.map((token) => sdkAddress(token.mint));

  // readFaucetInventory already fetched these public accounts. Reuse that
  // observation instead of issuing another four RPC reads for the same data.
  const observedSources: readonly FaucetObservedSourceAccount[] | undefined = inventory.observedSourceAccounts;
  const observedRecipients: readonly FaucetObservedRecipientAccount[] | undefined = inventory.observedRecipientAccounts;
  let distributorStatuses: readonly {
    readonly address: string; readonly mint: string; readonly exists: boolean; readonly balance: bigint | null;
  }[];
  let recipientAccounts: readonly VerifiedRecipientAccount[];
  if (observedSources && observedRecipients) {
    distributorStatuses = observedSources;
    recipientAccounts = observedRecipients.map((account) => ({
      mint: address(account.mint), derivedAddress: account.derivedAddress, address: account.address,
      exists: account.exists, programAddress: account.programAddress === null ? null : address(account.programAddress),
    }));
  } else {
    try {
      distributorStatuses = (await getTokenAccountsStatus(rpc, sdkAddress(distributor), sdkMints)).map((status) => ({
        address: String(status.address), mint: String(status.mint), exists: status.exists, balance: status.balance,
      }));
    } catch {
      // The SDK refuses any account owned by a program other than standard SPL.
      return unavailable("source-account-invalid");
    }
    try {
      recipientAccounts = await readFaucetRecipientAccounts(rpc, recipient);
    } catch (error) {
      if (error instanceof InvalidRecipientAccountError) return unavailable(error.reason);
      return unavailable("recipient-account-invalid");
    }
  }
  if (distributorStatuses.length !== FAUCET_TOKENS.length) {
    return unavailable("rpc-failure");
  }

  const sourceAccounts: VerifiedSourceAccount[] = [];

  for (const [index, token] of FAUCET_TOKENS.entries()) {
    const mint = address(token.mint);
    const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
    const [expectedSourceAta] = await findAssociatedTokenPda({
      owner: address(distributor), tokenProgram, mint,
    });
    const sourceStatus = distributorStatuses[index]!;

    if (String(sourceStatus.address) !== expectedSourceAta ||
        String(sourceStatus.mint) !== token.mint) return unavailable("source-account-invalid");

    if (!sourceStatus.exists || sourceStatus.balance === null) {
      return unavailable("source-account-missing");
    }
    let source: TokenAccountBalance;
    try {
      source = await getTokenAccount(rpc, sdkAddress(sourceStatus.address));
    } catch {
      return unavailable("source-account-invalid");
    }
    if (!tokenAccountFacts(source) || source.mint !== sdkMints[index] ||
        source.owner !== sdkAddress(distributor) || source.amount !== sourceStatus.balance) {
      return unavailable("source-account-invalid");
    }
    if (source.amount < token.perClaimAtoms) return unavailable("insufficient-token-balance");
    sourceAccounts.push({
      mint: token.mint,
      address: String(source.address),
      owner: String(source.owner),
      balance: source.amount,
      exists: true,
      programAddress: FAUCET_TOKEN_PROGRAM,
      state: source.state,
    });
  }

  const missingRecipientAtaCount = recipientAccounts.filter((account) => !account.exists).length;
  let rentExemption: bigint;
  try {
    rentExemption = await rpc.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE).send();
  } catch {
    return unavailable("rpc-failure");
  }
  if (rentExemption <= BigInt(0)) return unavailable("rpc-failure");
  // Every claim reserves the native payout, the transaction fee, RPC-priced
  // ATA rent and a fixed reserve for future fees. Stop safely when any part of
  // that budget cannot be covered.
  const perClaimCost = FAUCET_SOL_LAMPORTS + FAUCET_ESTIMATED_FEE_LAMPORTS +
    rentExemption * BigInt(missingRecipientAtaCount) + FAUCET_SOL_RESERVE_LAMPORTS;
  const estimatedCost = FAUCET_SOL_LAMPORTS + FAUCET_ESTIMATED_FEE_LAMPORTS +
    rentExemption * BigInt(missingRecipientAtaCount);
  const balance = BigInt(inventory.distributorBalanceLamports);
  if (balance < MIN_DISTRIBUTOR_LAMPORTS || balance < perClaimCost) {
    return unavailable("insufficient-sol");
  }

  let payout: FaucetPayoutInstructions;
  try {
    payout = await buildFaucetPayoutInstructions({
      distributor,
      recipient,
      tokenProgram: FAUCET_TOKEN_PROGRAM,
      sourceAccounts,
      recipientAccounts,
    });
  } catch {
    return unavailable("payout-preparation-failed");
  }

  return Object.freeze({
    status: "ready",
    genesisHash,
    distributor,
    recipient,
    sourceAccounts: Object.freeze(sourceAccounts),
    recipientAccounts: Object.freeze(recipientAccounts),
    ataCreationRequired: missingRecipientAtaCount > 0,
    missingRecipientAtaCount,
    rentExemptionLamports: rentExemption.toString(),
    estimatedCostLamports: estimatedCost.toString(),
    distributorBalanceLamports: balance.toString(),
    payout,
  });
}
