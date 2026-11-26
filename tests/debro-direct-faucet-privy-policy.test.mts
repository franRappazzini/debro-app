/**
 * LOCAL policy-model tests. These evaluate a small model of Privy's documented
 * rule semantics (DENY precedence, default DENY, per-instruction evaluation for
 * Solana) against the pinned policy document. They are deterministic offline
 * tests of OUR policy definition and are NOT evidence of live Privy enforcement.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";
import { address } from "@solana/kit";
import {
  FAUCET_DISTRIBUTOR_ADDRESS, FAUCET_TOKENS, FAUCET_TOKEN_PROGRAM,
} from "../lib/debro-direct/faucet/amounts.mts";
import {
  buildExpectedPrivyFaucetPolicy, EXPECTED_PRIVY_POLICY_NAME, verifyExpectedPrivyPolicy,
  type PrivyPolicyRuleLike,
} from "../lib/debro-direct/faucet/privy-policy.mts";

const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
const expected = await buildExpectedPrivyFaucetPolicy();
const sourceAtas = await Promise.all(FAUCET_TOKENS.map(async (token) =>
  (await findAssociatedTokenPda({
    owner: address(FAUCET_DISTRIBUTOR_ADDRESS), tokenProgram, mint: address(token.mint),
  }))[0]));

interface LocalInstruction {
  readonly programId: string;
  readonly instructionName?: string;
  readonly token?: Record<string, string>;
}

function tokenInstruction(index: number, overrides: Record<string, string> = {}): LocalInstruction {
  const token = FAUCET_TOKENS[index]!;
  return {
    programId: FAUCET_TOKEN_PROGRAM,
    instructionName: "TransferChecked",
    token: {
      authority: FAUCET_DISTRIBUTOR_ADDRESS,
      mint: token.mint,
      amount: token.perClaimAtoms.toString(),
      source: sourceAtas[index]!,
      ...overrides,
    },
  };
}

const ataInstruction: LocalInstruction = { programId: ASSOCIATED_TOKEN_PROGRAM_ADDRESS };

/** Deliberately small model of the documented semantics; never a Privy API call. */
function conditionMatches(
  condition: Record<string, unknown>, instruction: LocalInstruction,
): boolean {
  const source = condition.field_source;
  const field = String(condition.field);
  const operator = condition.operator;
  const wanted = condition.value;
  if (source === "system" && field === "current_unix_timestamp") return operator === "gte";
  if (source === "solana_program_instruction" && field === "programId") {
    return operator === "eq" && instruction.programId === wanted;
  }
  if (source === "solana_token_program_instruction") {
    if (field === "instructionName") return operator === "eq" && instruction.instructionName === wanted;
    if (instruction.token) {
      const key = field.startsWith("TransferChecked.") ? field.slice("TransferChecked.".length) : field;
      return operator === "eq" && instruction.token[key] === wanted;
    }
  }
  return false;
}

function localDecision(
  rules: readonly PrivyPolicyRuleLike[], method: string, instructions: readonly LocalInstruction[],
): "ALLOW" | "DENY" {
  const candidates = rules.filter((rule) => rule.method === method);
  const empty: LocalInstruction = { programId: "" };
  const evaluate = (instruction: LocalInstruction) => {
    const matches = candidates.filter((rule) => rule.conditions.every((condition) =>
      conditionMatches(condition as Record<string, unknown>, instruction)));
    if (matches.some((rule) => rule.action === "DENY")) return "DENY" as const;
    if (matches.some((rule) => rule.action === "ALLOW")) return "ALLOW" as const;
    return "DENY" as const;
  };
  if (method === "signTransaction") {
    if (instructions.length === 0) return "DENY";
    return instructions.every((instruction) => evaluate(instruction) === "ALLOW") ? "ALLOW" : "DENY";
  }
  return evaluate(empty);
}

test("regression: no wildcard DENY and no unsupported Tron/Sui methods in the Solana policy", () => {
  assert.equal(expected.version, "1.0");
  assert.equal(expected.chain_type, "solana");
  assert.equal(expected.name, EXPECTED_PRIVY_POLICY_NAME);
  assert.equal(expected.rules.some((rule) => rule.method === "*"), false,
    "a wildcard rule would override legitimate ALLOW rules because DENY takes precedence");
  assert.equal(expected.rules.some((rule) => rule.action === "DENY" && rule.method === "signTransaction"), false);
  for (const method of ["signRawMessageBytes", "signTransactionBytes"]) {
    assert.equal(expected.rules.some((rule) => rule.method === method), false, `${method} is Tron/Sui only`);
  }
  const validSolanaMethods = new Set([
    "signMessage", "signAndSendTransaction", "signTransaction", "exportPrivateKey", "exportSeedPhrase",
  ]);
  for (const rule of expected.rules) {
    assert.equal(validSolanaMethods.has(rule.method), true, `unsupported method: ${rule.method}`);
    assert.equal(rule.action === "ALLOW" || rule.action === "DENY", true);
  }
  assert.deepEqual(
    expected.rules.filter((rule) => rule.method === "signTransaction").map((rule) => rule.name),
    ["allow-ata-creation", "allow-dstock-transfer", "allow-dusdc-transfer"],
  );
  assert.equal(verifyExpectedPrivyPolicy({ ...expected, owner_id: "owner-quorum" }, "owner-quorum", expected), true);
  assert.equal(verifyExpectedPrivyPolicy({
    ...expected, owner_id: "owner-quorum",
    rules: [...expected.rules, { name: "wildcard-deny", method: "*", action: "DENY", conditions: [] }],
  }, "owner-quorum", expected), false);
});

test("local policy model: canonical payout instructions are allowed", () => {
  assert.equal(localDecision(expected.rules, "signTransaction", [ataInstruction]), "ALLOW");
  assert.equal(localDecision(expected.rules, "signTransaction", [tokenInstruction(0)]), "ALLOW");
  assert.equal(localDecision(expected.rules, "signTransaction", [tokenInstruction(1)]), "ALLOW");
  assert.equal(localDecision(expected.rules, "signTransaction", [
    ataInstruction, tokenInstruction(0), tokenInstruction(1),
  ]), "ALLOW");
});

test("local policy model: mismatched mint, amount, authority or source is denied", () => {
  const other = FAUCET_TOKENS[1]!;
  const denials: LocalInstruction[] = [
    tokenInstruction(0, { amount: other.perClaimAtoms.toString() }),
    tokenInstruction(1, { amount: FAUCET_TOKENS[0]!.perClaimAtoms.toString() }),
    tokenInstruction(0, { mint: other.mint, amount: FAUCET_TOKENS[0]!.perClaimAtoms.toString() }),
    tokenInstruction(1, { mint: FAUCET_TOKENS[0]!.mint, amount: FAUCET_TOKENS[1]!.perClaimAtoms.toString() }),
    tokenInstruction(0, { source: sourceAtas[1]! }),
    tokenInstruction(1, { source: sourceAtas[0]! }),
    tokenInstruction(0, { authority: "some-other-authority" }),
    { ...tokenInstruction(0), instructionName: "Transfer" },
  ];
  for (const instruction of denials) {
    assert.equal(localDecision(expected.rules, "signTransaction", [instruction]), "DENY", JSON.stringify(instruction));
  }
  assert.equal(localDecision(expected.rules, "signTransaction", [tokenInstruction(0), tokenInstruction(1, { amount: "1" })]), "DENY");
});

test("local policy model: unrelated instructions and methods default to deny", () => {
  const unrelated: LocalInstruction[] = [
    { programId: "11111111111111111111111111111111", instructionName: "Transfer" },
    { programId: FAUCET_TOKEN_PROGRAM, instructionName: "MintTo", token: { mint: FAUCET_TOKENS[0]!.mint } },
    { programId: "OtherProgram11111111111111111111111111111" },
  ];
  for (const instruction of unrelated) {
    assert.equal(localDecision(expected.rules, "signTransaction", [instruction]), "DENY", JSON.stringify(instruction));
  }
  for (const method of [
    "signMessage", "signAndSendTransaction", "exportPrivateKey", "exportSeedPhrase", "transfer", "unknown-method",
  ]) {
    assert.equal(localDecision(expected.rules, method, []), "DENY", method);
  }
});

test("documentation states the policy limits and does not claim live enforcement", () => {
  const docs = readFileSync(new URL("../docs/debro-direct/privy-signer.md", import.meta.url), "utf8");
  assert.match(docs, /DENY takes precedence/u);
  assert.match(docs, /wildcard DENY/u);
  assert.match(docs, /cumulative/u);
  assert.match(docs, /compromised runtime authorization credentials/iu);
  assert.match(docs, /not proof of\s+live provider-policy\s+enforcement/u);
});
