/** Plain status contract shared by the API route and the demo-token page. */

import { atomsToDisplay, FAUCET_SOL_DISPLAY, FAUCET_TOKENS } from "./amounts.mts";
import { DEFAULT_CLAIM_POLICY } from "./policy.mts";

export type FaucetUnavailableReason =
  | "disabled"
  | "owner-approval-missing"
  | "configuration-invalid"
  | "claim-store-unavailable"
  | "distribution-not-activated";

export interface FaucetAmountDTO {
  readonly symbol: string;
  readonly mint: string;
  readonly amount: string;
}

export interface FaucetStatusDTO {
  readonly available: boolean;
  readonly reason: FaucetUnavailableReason | null;
  readonly amounts: readonly FaucetAmountDTO[];
  /** Fixed native amount sent with every claim, including its unit. */
  readonly solAmount: string;
  readonly cooldownHours: number;
}

export function faucetStatus(reason: FaucetUnavailableReason | null): FaucetStatusDTO {
  return {
    available: reason === null,
    reason,
    amounts: FAUCET_TOKENS.map((token) => ({
      symbol: token.symbol,
      mint: token.mint,
      amount: atomsToDisplay(token.perClaimAtoms),
    })),
    solAmount: FAUCET_SOL_DISPLAY,
    cooldownHours: Math.round(DEFAULT_CLAIM_POLICY.cooldownMs / 3_600_000),
  };
}

export type FaucetViewState =
  | "loading" | "unavailable" | "no-wallet" | "eligible" | "processing" | "success" | "cooldown" | "error";

export function faucetViewState(input: {
  readonly loaded: boolean;
  readonly available: boolean;
  readonly wallet: string | null;
  readonly busy: boolean;
  readonly outcome: "success" | "cooldown" | "error" | null;
}): FaucetViewState {
  if (!input.loaded) return "loading";
  if (!input.available) return "unavailable";
  if (!input.wallet) return "no-wallet";
  if (input.busy) return "processing";
  if (input.outcome) return input.outcome;
  return "eligible";
}
