import { base58Encode } from "../address.mts";
import {
  FAUCET_DECIMALS, FAUCET_TOKEN_PROGRAM, FAUCET_TOKENS, FORBIDDEN_MINT_AUTHORITY,
  MIN_DISTRIBUTOR_LAMPORTS,
} from "./amounts.mts";

export interface MintFacts {
  readonly owner: string;
  readonly authority: string | null;
  readonly supply: bigint;
  readonly decimals: number;
  readonly initialized: boolean;
  readonly freezeAuthority: string | null;
}

/**
 * Decode the standard 82-byte SPL Token Mint account. Both authorities are
 * COption<Pubkey>: a four-byte little-endian discriminator (0 = absent, 1 =
 * present) followed by a 32-byte key only when present. Everything else is
 * validated before it can be trusted: wrong lengths, discriminators, flags or
 * a missing authority produce null, never a partial address.
 */
export function decodeMintAccount(value: unknown): MintFacts | null {
  if (!value || typeof value !== "object") return null;
  const account = value as { owner?: unknown; data?: unknown };
  if (typeof account.owner !== "string" || !Array.isArray(account.data)) return null;
  const [encoded, encoding] = account.data;
  if (typeof encoded !== "string" || (encoding !== undefined && encoding !== "base64")) return null;

  let bytes: Buffer;
  try {
    bytes = Buffer.from(encoded, "base64");
  } catch {
    return null;
  }
  if (bytes.length !== 82) return null;

  const authorityOption = bytes.readUInt32LE(0);
  if (authorityOption !== 0 && authorityOption !== 1) return null;
  const freezeOption = bytes.readUInt32LE(46);
  if (freezeOption !== 0 && freezeOption !== 1) return null;
  const initializedFlag = bytes[45];
  if (initializedFlag !== 0 && initializedFlag !== 1) return null;

  return {
    owner: account.owner,
    authority: authorityOption === 1 ? base58Encode(bytes.subarray(4, 36)) : null,
    supply: bytes.readBigUInt64LE(36),
    decimals: bytes[44]!,
    initialized: initializedFlag === 1,
    freezeAuthority: freezeOption === 1 ? base58Encode(bytes.subarray(50, 82)) : null,
  };
}

export interface TokenStatusLike {
  readonly mint: string;
  readonly exists: boolean;
  readonly balance: bigint | null;
}

/** Public, already-validated observations reused by the payout preflight. */
export interface FaucetObservedSourceAccount {
  readonly mint: string;
  readonly address: string;
  readonly owner: string;
  readonly balance: bigint | null;
  readonly exists: boolean;
}

export interface FaucetObservedRecipientAccount {
  readonly mint: string;
  readonly derivedAddress: string;
  readonly address: string | null;
  readonly exists: boolean;
  readonly programAddress: string | null;
}

export interface FaucetInventoryDTO {
  readonly genesisHash: string;
  readonly mintsVerified: boolean;
  readonly inventorySufficient: boolean;
  readonly solSufficient: boolean;
  readonly missingRecipientAccounts: boolean;
  readonly distributorBalanceLamports: string;
  /** Optional observation payload; callers may supply an equivalent snapshot in tests. */
  readonly observedSourceAccounts?: readonly FaucetObservedSourceAccount[];
  readonly observedRecipientAccounts?: readonly FaucetObservedRecipientAccount[];
}

/** The deployed mints must keep the exact program, precision and authority. */
export function verifyMintFacts(facts: MintFacts): boolean {
  return facts.owner === FAUCET_TOKEN_PROGRAM &&
    facts.decimals === FAUCET_DECIMALS &&
    facts.initialized &&
    facts.authority === FORBIDDEN_MINT_AUTHORITY &&
    facts.freezeAuthority === null &&
    facts.supply > BigInt(0);
}

export function distributorHasInventory(statuses: readonly TokenStatusLike[]): boolean {
  return FAUCET_TOKENS.every((expected) => {
    const status = statuses.find((item) => item.mint === expected.mint);
    return status !== undefined && status.exists && status.balance !== null &&
      status.balance >= expected.perClaimAtoms;
  });
}

export function recipientNeedsAccounts<T extends Pick<TokenStatusLike, "exists">>(statuses: readonly T[]): boolean {
  return statuses.some((status) => !status.exists);
}

/**
 * `MIN_DISTRIBUTOR_LAMPORTS` already reserves the fixed 0.05 SOL payout, the
 * transaction fee, ATA rent and a future-fee reserve for one claim.
 */
export function hasEnoughSol(lamports: bigint): boolean {
  return lamports >= MIN_DISTRIBUTOR_LAMPORTS;
}
