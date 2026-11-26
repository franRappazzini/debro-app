/**
 * Reviewed, pinned design of the restrictive Privy policy for the faucet signer.
 *
 * Nothing here creates, installs or mutates a policy. The Owner must create the
 * policy in the isolated dev3 Privy app with exactly these rules, assign an
 * Owner-controlled key quorum as its owner, and attach it to the new wallet. At
 * signing time DeBro reads the live policy and wallet and refuses to sign unless
 * they still match this document.
 *
 * Privy evaluates these conditions per Solana instruction and applies DENY
 * precedence, defaulting to DENY when no rule matches. There is deliberately no
 * wildcard DENY rule: because DENY wins over ALLOW, such a rule would block even
 * the legitimate signTransaction rules. Conditions that need whole-transaction
 * knowledge remain DeBro's responsibility; see docs/debro-direct/privy-signer.md.
 */

import { isDeepStrictEqual } from "node:util";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";
import { address } from "@solana/kit";
import { FAUCET_DISTRIBUTOR_ADDRESS, FAUCET_TOKEN_PROGRAM, FAUCET_TOKENS } from "./amounts.mts";

export const EXPECTED_PRIVY_POLICY_NAME = "debro-direct-faucet-devnet-sign-only";

/** Always-true condition: Solana policy rules must declare at least one condition. */
const always = {
  field_source: "system", field: "current_unix_timestamp", operator: "gte", value: "0",
} as const;

export interface PrivyPolicyRuleLike {
  readonly name: string;
  readonly method: string;
  readonly action: string;
  readonly conditions: readonly Record<string, unknown>[];
  readonly id?: string;
}

export interface PrivyPolicySnapshotLike {
  readonly version: string;
  readonly name: string;
  readonly chain_type: string;
  readonly owner_id: string | null;
  readonly rules: readonly PrivyPolicyRuleLike[];
}

export interface ExpectedPrivyFaucetPolicy {
  readonly version: "1.0";
  readonly name: string;
  readonly chain_type: "solana";
  readonly rules: readonly PrivyPolicyRuleLike[];
}

export interface ExpectedPrivyFaucetPolicyInput {
  /** Derived source ATAs of the approved distributor, ordered as FAUCET_TOKENS. */
  readonly sourceAtas: readonly string[];
}

/**
 * Build the exact rule set from the repository's fixed token parameters. The
 * only wallet-specific values are the distributor source ATAs, which are
 * deterministically derived from the pinned public address.
 */
export async function buildExpectedPrivyFaucetPolicy(
  input: ExpectedPrivyFaucetPolicyInput = {
    sourceAtas: [],
  },
): Promise<ExpectedPrivyFaucetPolicy> {
  const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
  const derived = input.sourceAtas.length > 0 ? input.sourceAtas : await Promise.all(
    FAUCET_TOKENS.map(async (token) => {
      const [ata] = await findAssociatedTokenPda({
        owner: address(FAUCET_DISTRIBUTOR_ADDRESS), tokenProgram, mint: address(token.mint),
      });
      return ata;
    }),
  );
  if (derived.length !== FAUCET_TOKENS.length) throw new Error("invalid policy inputs");

  return Object.freeze({
    version: "1.0" as const,
    name: EXPECTED_PRIVY_POLICY_NAME,
    chain_type: "solana" as const,
    rules: Object.freeze([
      // DENY takes precedence over ALLOW, so these are hard stops on every
      // method that is not part of the sign-only faucet flow.
      { name: "deny-sign-message", method: "signMessage", action: "DENY", conditions: [always] },
      { name: "deny-sign-and-send-transaction", method: "signAndSendTransaction", action: "DENY", conditions: [always] },
      { name: "deny-private-key-export", method: "exportPrivateKey", action: "DENY", conditions: [] },
      { name: "deny-seed-phrase-export", method: "exportSeedPhrase", action: "DENY", conditions: [] },
      // No wildcard DENY: Privy denies by default when no rule resolves, and a
      // wildcard DENY would override the legitimate signTransaction ALLOW rules.
      {
        name: "allow-ata-creation", method: "signTransaction", action: "ALLOW",
        conditions: [
          { field_source: "solana_program_instruction", field: "programId", operator: "eq", value: ASSOCIATED_TOKEN_PROGRAM_ADDRESS },
        ],
      },
      // Separate, precisely correlated rules: each token's mint is bound to its
      // own fixed amount, source ATA and authority in a single rule.
      ...FAUCET_TOKENS.map((token, index) => ({
        name: `allow-${token.symbol.toLowerCase()}-transfer`,
        method: "signTransaction",
        action: "ALLOW",
        conditions: [
          { field_source: "solana_program_instruction", field: "programId", operator: "eq", value: FAUCET_TOKEN_PROGRAM },
          { field_source: "solana_token_program_instruction", field: "instructionName", operator: "eq", value: "TransferChecked" },
          { field_source: "solana_token_program_instruction", field: "TransferChecked.authority", operator: "eq", value: FAUCET_DISTRIBUTOR_ADDRESS },
          { field_source: "solana_token_program_instruction", field: "TransferChecked.mint", operator: "eq", value: token.mint },
          { field_source: "solana_token_program_instruction", field: "TransferChecked.amount", operator: "eq", value: token.perClaimAtoms.toString() },
          { field_source: "solana_token_program_instruction", field: "TransferChecked.source", operator: "eq", value: derived[index] },
        ],
      })),
    ]),
  });
}

function ruleWithoutId(rule: PrivyPolicyRuleLike) {
  return Object.fromEntries(Object.entries(rule).filter(([key]) => key !== "id"));
}

/** Compare a live policy snapshot with the reviewed design, ignoring server-assigned rule IDs. */
export function verifyExpectedPrivyPolicy(
  policy: unknown, expectedOwnerId: string, expected: ExpectedPrivyFaucetPolicy,
): boolean {
  if (policy === null || typeof policy !== "object") return false;
  const snapshot = policy as Partial<PrivyPolicySnapshotLike>;
  if (snapshot.version !== expected.version || snapshot.name !== expected.name ||
      snapshot.chain_type !== expected.chain_type || snapshot.owner_id !== expectedOwnerId ||
      !Array.isArray(snapshot.rules) || snapshot.rules.length !== expected.rules.length) return false;
  return expected.rules.every((rule, index) => {
    const live = snapshot.rules![index];
    return live !== null && typeof live === "object" && isDeepStrictEqual(ruleWithoutId(live), ruleWithoutId(rule));
  });
}
