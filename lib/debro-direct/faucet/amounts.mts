/**
 * Fixed, verified Devnet demo-token parameters. No endpoint or secret lives here.
 * Amounts are integer atoms at the verified six-decimal precision; users cannot
 * choose amounts.
 */

import { isValidSolanaAddress } from "../address.mts";
import { DIRECT_DSTOCK_MINT, DIRECT_DUSDC_MINT, DIRECT_PROGRAM_ID } from "../config.mts";

export const FAUCET_DECIMALS = 6;
export const FAUCET_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/**
 * The single authoritative distributor identity used by every validation module,
 * source-ATA derivation, configuration check and test. It is the original,
 * already-funded Devnet distributor restored for the isolated Dev3 faucet. The
 * private key is never present in source: the server-only signer derives its
 * public address from the provisioned keypair and refuses to sign unless it
 * matches this pinned address.
 */
export const FAUCET_DISTRIBUTOR_ADDRESS = "fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN";

/**
 * Correctly decoded from the 82-byte SPL Mint accounts on Devnet (COption at
 * bytes 0–3, key at 4–35): both demo mints share this public mint authority.
 * It is the same public address as the program upgrade authority below; an
 * earlier byte-offset bug produced a different, truncated value.
 */
export const FORBIDDEN_MINT_AUTHORITY = "frannq65UH1SSUTEikChgy5h6xrx11pNpWyZ3bytUys";

/**
 * Upgrade authority decoded from the deployed program's ProgramData account on
 * Devnet (genesis `EtWTRABZa…oxPkrZBG`). Public data, never a private key.
 */
export const FORBIDDEN_UPGRADE_AUTHORITY = "frannq65UH1SSUTEikChgy5h6xrx11pNpWyZ3bytUys";

export const FAUCET_TOKENS = [
  { symbol: "dSTOCK", mint: DIRECT_DSTOCK_MINT, perClaimAtoms: BigInt(2_000_000) },
  { symbol: "dUSDC", mint: DIRECT_DUSDC_MINT, perClaimAtoms: BigInt(20_000_000) },
] as const;

export type FaucetSymbol = typeof FAUCET_TOKENS[number]["symbol"];

/**
 * The single authoritative native payout: exactly 0.05 Devnet SOL (50,000,000
 * lamports) per new claim. Fixed for every claim; never client-selectable.
 */
export const FAUCET_SOL_LAMPORTS = BigInt(50_000_000);

/** One SOL in lamports (9 decimals), used only to derive the display. */
const LAMPORTS_PER_SOL = BigInt(1_000_000_000);

function lamportsToSolDisplay(lamports: bigint): string {
  const whole = lamports / LAMPORTS_PER_SOL;
  const fraction = (lamports % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/u, "");
  return fraction.length > 0 ? `${whole}.${fraction} SOL` : `${whole} SOL`;
}

/** Human-readable display derived from the single native amount constant. */
export const FAUCET_SOL_DISPLAY = lamportsToSolDisplay(FAUCET_SOL_LAMPORTS);

/** Conservative allowance for the single-signature transaction fee (no priority fee). */
export const FAUCET_ESTIMATED_FEE_LAMPORTS = BigInt(100_000);
/** Conservative per-ATA rent estimate used for the SOL floor before RPC pricing. */
export const FAUCET_ATA_RENT_ESTIMATE_LAMPORTS = BigInt(2_040_000);
/** Fixed reserve retained after each claim for future fees and ATA rent. */
export const FAUCET_SOL_RESERVE_LAMPORTS = BigInt(10_000_000);

/**
 * Distributor SOL floor: one full native payout, one transaction fee, two ATA
 * rents and a reserve for future fees. Every claim reserves all of these; the
 * RPC-priced rent is still checked separately by payout preflight.
 */
export const MIN_DISTRIBUTOR_LAMPORTS =
  FAUCET_SOL_LAMPORTS + FAUCET_ESTIMATED_FEE_LAMPORTS +
  BigInt(2) * FAUCET_ATA_RENT_ESTIMATE_LAMPORTS + FAUCET_SOL_RESERVE_LAMPORTS;

export function isAllowedDistributor(address: unknown): address is string {
  return (
    isValidSolanaAddress(address) &&
    address !== FORBIDDEN_MINT_AUTHORITY &&
    address !== FORBIDDEN_UPGRADE_AUTHORITY &&
    address !== DIRECT_PROGRAM_ID &&
    !FAUCET_TOKENS.some((token) => token.mint === address)
  );
}

export function atomsToDisplay(atoms: bigint): string {
  const unit = BigInt(1_000_000);
  const whole = atoms / unit;
  const fraction = (atoms % unit).toString().padStart(6, "0").replace(/0+$/u, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : String(whole);
}
