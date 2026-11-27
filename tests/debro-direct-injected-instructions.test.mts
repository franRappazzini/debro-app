import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPair } from "@solana/kit";
import { address } from "@debro-direct/solana-kit";
import { base58Encode } from "../lib/debro-direct/address.mts";
import { describeMessageDifference } from "../lib/debro-direct/wire.mts";
import { classifySignResult } from "../lib/debro-direct/wallet/contract.mts";
import { logWalletSignDiagnostic } from "../lib/debro-direct/wallet/diagnostics.mts";
import { verifiedTradeSignature } from "../lib/debro-direct/trading-wire.mts";
import {
  computeBudgetInstructions, computeBudgetProgram, fixtureBlockhash,
  fixtureMaker, makeFillFixture,
} from "./fixtures/debro-direct.mts";

async function fixtureSigner() {
  const { publicKey } = await generateKeyPair();
  const raw = await crypto.subtle.exportKey("raw", publicKey);
  return base58Encode(new Uint8Array(raw));
}

test("the observed 13-key/1-instruction shape with two Compute Budget additions is classified", async () => {
  const signer = await fixtureSigner();
  const reviewed = await makeFillFixture(signer);
  const returned = await makeFillFixture(signer, computeBudgetInstructions());
  const diff = describeMessageDifference(reviewed.bytes.subarray(65), returned.bytes.subarray(65));

  assert.equal(diff.unsignedAccountKeyCount, 13);
  assert.equal(diff.signedAccountKeyCount, 14);
  assert.equal(diff.unsignedInstructionCount, 1);
  assert.equal(diff.signedInstructionCount, 3);
  assert.equal(diff.headerMatches, false);
  assert.equal(diff.feePayerMatches, true);
  assert.equal(diff.blockhashMatches, true);
  assert.equal(diff.category, "header", "first structural difference remains the header");
  assert.equal(diff.addedInstructionCount, 2);
  assert.equal(diff.addedComputeBudgetLimitCount, 1);
  assert.equal(diff.addedComputeBudgetPriceCount, 1);
  assert.equal(diff.addedComputeBudgetOtherCount, 0);
  assert.equal(diff.addedUnknownProgramCount, 0);
  assert.equal(diff.addedAccountKeyCount, 1);
  assert.equal(diff.addedInstructionsAlignment, "matched");
  assert.equal(diff.addedInstructionsAllComputeBudget, true);
});

test("an added unknown or guard instruction is reported without being attributed to Compute Budget", async () => {
  const signer = await fixtureSigner();
  const reviewed = await makeFillFixture(signer);
  const unknown = {
    programAddress: address("11111111111111111111111111111111"),
    accounts: [],
    data: Uint8Array.of(0),
  };
  const otherComputeBudget = {
    programAddress: address(computeBudgetProgram),
    accounts: [],
    data: Uint8Array.of(4, 1, 0, 0, 0),
  };
  const returned = await makeFillFixture(signer, [...computeBudgetInstructions(), unknown, otherComputeBudget]);
  const diff = describeMessageDifference(reviewed.bytes.subarray(65), returned.bytes.subarray(65));
  assert.equal(diff.addedUnknownProgramCount, 1);
  assert.equal(diff.addedComputeBudgetLimitCount, 1);
  assert.equal(diff.addedComputeBudgetPriceCount, 1);
  assert.equal(diff.addedComputeBudgetOtherCount, 1);
  assert.equal(diff.addedInstructionsAlignment, "matched");
  assert.equal(diff.addedInstructionsAllComputeBudget, false);
});

test("an unapproved added-instruction message is rejected by client and server", async () => {
  const signer = await fixtureSigner();
  const reviewed = await makeFillFixture(signer);
  const returned = await makeFillFixture(signer, computeBudgetInstructions());
  const signature = new Uint8Array(64).fill(0x55);
  const wire = Uint8Array.from([1, ...signature, ...returned.bytes.subarray(65)]);
  const outcome = await classifySignResult(wire, reviewed.bytes, signer);
  assert.equal(outcome.status, "error");
  assert.equal(outcome.code, "message-mismatch");
  assert.equal(outcome.signed, undefined);
  assert.equal(outcome.diagnostic?.messageDiff?.addedComputeBudgetLimitCount, 1);
  assert.equal(outcome.diagnostic?.messageDiff?.addedComputeBudgetPriceCount, 1);
  assert.equal(
    verifiedTradeSignature(
      Buffer.from(wire).toString("base64"),
      Buffer.from(reviewed.bytes).toString("base64"),
      signer,
    ),
    null,
    "server rejects the changed message independently",
  );
});

test("added-instruction diagnostics stay closed and leak no program ids, data or encodings", async () => {
  const signer = await fixtureSigner();
  const reviewed = await makeFillFixture(signer);
  const returned = await makeFillFixture(signer, computeBudgetInstructions());
  const signature = new Uint8Array(64).fill(0x55);
  const wire = Uint8Array.from([1, ...signature, ...returned.bytes.subarray(65)]);
  const outcome = await classifySignResult(wire, reviewed.bytes, signer);

  const lines: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => { lines.push(line); };
  try {
    logWalletSignDiagnostic(outcome.code ?? "wallet-error", outcome.diagnostic ?? null);
  } finally {
    console.warn = original;
  }
  assert.equal(lines.length, 1);
  const line = lines[0]!;
  const entry = JSON.parse(line);
  assert.equal(entry.event, "debro_direct_wallet_sign_response");
  assert.equal(entry.code, "message-mismatch");
  assert.equal(entry.addedInstructionCount, 2);
  assert.equal(entry.addedComputeBudgetLimitCount, 1);
  assert.equal(entry.addedComputeBudgetPriceCount, 1);
  assert.equal(entry.addedUnknownProgramCount, 0);
  assert.equal(entry.addedAccountKeyCount, 1);
  assert.equal(entry.addedInstructionsAllComputeBudget, true);
  assert.equal(line.includes(computeBudgetProgram), false);
  assert.equal(line.includes(fixtureBlockhash), false);
  assert.equal(line.includes(fixtureMaker), false);
  assert.equal(line.includes(signer), false);
  assert.equal(line.includes(Buffer.from(signature).toString("base64")), false);
  assert.equal(line.includes(Buffer.from(signature).toString("hex")), false);
  assert.equal(line.includes(Buffer.from(returned.bytes.subarray(65)).toString("base64")), false);
  assert.equal(line.includes(Buffer.from(returned.bytes.subarray(65)).toString("hex")), false);
  assert.equal(line.includes("2,64,13,3,0"), false);
});
