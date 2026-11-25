/**
 * Devnet-only configuration for the isolated DeBro Direct proof of concept.
 *
 * These values mirror the pinned SDK's verified deployment. They are duplicated
 * as plain strings so client code never imports the SDK's Kit 8 `Address` type.
 * The authoritative values remain in @debro-direct/sdk and are validated again
 * by the server-side SDK reads.
 */

// Endpoint URLs are never hardcoded here: see `rpc-config.mts` for the
// environment-driven HTTP/WSS configuration shared by client and server.
export const DIRECT_DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const DIRECT_DEVNET_CAIP2 = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
export const DIRECT_DEVNET_CHAIN = "solana:devnet" as const;

export const DIRECT_PROGRAM_ID = "debNap92avBR7XyNqzy59U78UsE62bjzcAThWRwFvRk";
export const DIRECT_MARKET_ID = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";
export const DIRECT_DSTOCK_MINT = "6mgRpCZpjBCdRYuuqDCNgbm9MoUS6h9iY7Tw3n8tw5Tb";
export const DIRECT_DUSDC_MINT = "GiuSvgAHzSYgP7HVFSpqYcCbCDkChLs9d3KMi4pbkWe2";

/** Accept Privy's named Devnet chain and the genesis-anchored CAIP-2 form. */
export function isDevnetChain(chain: string | null | undefined): boolean {
  return chain === DIRECT_DEVNET_CHAIN || chain === DIRECT_DEVNET_CAIP2;
}

/** The RPC genesis hash must match before any DeBro Direct read is trusted. */
export function isDevnetGenesisHash(hash: string | null | undefined): boolean {
  return hash === DIRECT_DEVNET_GENESIS_HASH;
}
