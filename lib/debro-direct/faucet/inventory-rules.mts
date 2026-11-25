import {
  FAUCET_DECIMALS, FAUCET_TOKEN_PROGRAM, FAUCET_TOKENS, FORBIDDEN_MINT_AUTHORITY,
  MIN_DISTRIBUTOR_LAMPORTS,
} from "./amounts.mts";

export interface MintFacts {
  readonly owner: string;
  readonly decimals: number;
  readonly initialized: boolean;
  readonly authority: string;
}

export interface TokenStatusLike {
  readonly mint: string;
  readonly exists: boolean;
  readonly balance: bigint | null;
}

export interface FaucetInventoryDTO {
  readonly genesisHash: string;
  readonly mintsVerified: boolean;
  readonly inventorySufficient: boolean;
  readonly solSufficient: boolean;
  readonly missingRecipientAccounts: boolean;
  readonly distributorBalanceLamports: string;
}

/** The deployed mints must keep the exact program, precision and authority. */
export function verifyMintFacts(facts: MintFacts): boolean {
  return facts.owner === FAUCET_TOKEN_PROGRAM &&
    facts.decimals === FAUCET_DECIMALS &&
    facts.initialized &&
    facts.authority === FORBIDDEN_MINT_AUTHORITY;
}

export function distributorHasInventory(statuses: readonly TokenStatusLike[]): boolean {
  return FAUCET_TOKENS.every((expected) => {
    const status = statuses.find((item) => item.mint === expected.mint);
    return status !== undefined && status.exists && status.balance !== null &&
      status.balance >= expected.perClaimAtoms;
  });
}

export function recipientNeedsAccounts(statuses: readonly TokenStatusLike[]): boolean {
  return statuses.some((status) => !status.exists);
}

export function hasEnoughSol(lamports: bigint): boolean {
  return lamports >= MIN_DISTRIBUTOR_LAMPORTS;
}
