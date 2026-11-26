/** Plain, JSON-safe DTOs. SDK/Kit types never cross this boundary. */

export interface DirectMarketDTO {
  readonly programAddress: string;
  readonly marketAddress: string;
  readonly tokenProgram: string;
  readonly baseMint: string;
  readonly quoteMint: string;
  readonly baseLotSize: string;
  readonly priceTick: string;
  readonly baseDecimals: number;
  readonly quoteDecimals: number;
  readonly version: number;
  readonly bump: number;
}

export interface DirectOrderDTO {
  readonly address: string;
  readonly maker: string;
  readonly side: "bid" | "ask";
  readonly price: string;
  readonly priceDisplay: string;
  readonly remainingLots: string;
  readonly remainingBase: string;
  readonly remainingQuote: string;
  readonly lifecycle: string;
  readonly expiresAt: string | null;
}

export interface DirectTokenDTO {
  readonly symbol: "dSTOCK" | "dUSDC";
  readonly mint: string;
  readonly associatedTokenAccount: string;
  readonly exists: boolean;
  readonly balance: string | null;
  readonly balanceDisplay: string | null;
}

export interface DirectOnboardingDTO {
  readonly complete: boolean;
  readonly missingTokenAccounts: number;
  readonly setupInstructionCount: number;
}

export interface DirectSnapshotDTO {
  readonly network: "devnet";
  readonly genesisHash: string;
  // No RPC URL is returned: the configured endpoint may become private later.
  readonly checkedAt: string;
  readonly market: DirectMarketDTO;
  readonly orders: readonly DirectOrderDTO[];
  readonly walletAddress: string | null;
  readonly lamports?: string;
  readonly tokens: readonly DirectTokenDTO[] | null;
  readonly onboarding: DirectOnboardingDTO | null;
  readonly error: string | null;
}

export interface DirectReadErrorDTO {
  readonly error: string;
  readonly code: string | null;
}
