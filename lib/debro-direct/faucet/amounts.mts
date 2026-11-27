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

/** Conservative floor for two ATA creations plus transfers on Devnet. */
export const MIN_DISTRIBUTOR_LAMPORTS = BigInt(10_000_000);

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
