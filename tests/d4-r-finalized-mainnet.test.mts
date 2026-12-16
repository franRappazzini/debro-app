import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createSolanaRpcFromTransport, getBase58Decoder, signature, type RpcTransport } from "@solana/kit";
import { finalizedWalletEffects, readFinalizedBalanceEffects } from "../lib/transactions/jupiter-balance-effects.mts";
import { managedBalanceEffects, validateManagedTrace } from "../lib/transactions/jupiter-managed-swap.mts";
import { readLookupTable } from "../lib/transactions/lookup-tables.mts";
import { decodeV0Transaction, inspectV0Transaction } from "../lib/transactions/wire.mts";

const txId = signature("CEsLZUGuy92HR2BFNKEca1wqcLJoPGYYWPv98yotMrk3NXf8DLooMcP821cZPT6rq8jQH1DqHSxaPxL6QG4KD8W");
const fixture = JSON.parse(await readFile(new URL("./fixtures/d4-r-finalized-mainnet.json", import.meta.url), "utf8"));

test("public D4-R finalized responses preserve Kit V0, ALT, CPI and balance contracts", async () => {
  const transport: RpcTransport = async <TResponse,>({ payload }: Parameters<RpcTransport>[0]) => {
    const { method, params } = payload as { method: string; params: unknown[] };
    if (method === "getTransaction") {
      // Kit omits the default finalized commitment at its transport boundary.
      const options = params[1] as { encoding: "base64" | "jsonParsed" };
      assert.deepEqual(params, [txId, { encoding: options.encoding, maxSupportedTransactionVersion: 0 }]);
      return { jsonrpc: "2.0", id: "fixture", result: fixture[options.encoding] } as TResponse;
    }
    assert.equal(method, "getSignatureStatuses");
    assert.deepEqual(params, [[txId], { searchTransactionHistory: true }]);
    return { jsonrpc: "2.0", id: "fixture", result: fixture.status } as TResponse;
  };
  const rpc = createSolanaRpcFromTransport(transport);
  const [base, parsed, statuses] = await Promise.all([
    rpc.getTransaction(txId, { encoding: "base64", commitment: "finalized", maxSupportedTransactionVersion: 0 }).send(),
    rpc.getTransaction(txId, { encoding: "jsonParsed", commitment: "finalized", maxSupportedTransactionVersion: 0 }).send(),
    rpc.getSignatureStatuses([txId], { searchTransactionHistory: true }).send(),
  ]);
  assert.ok(base?.meta && parsed?.meta);
  assert.equal(base.version, BigInt(0));
  assert.equal(parsed.version, BigInt(0));
  assert.equal(base.slot, BigInt(477427208));
  assert.equal(base.slot, parsed.slot);
  assert.equal(base.slot, statuses.value[0]?.slot);
  assert.equal(statuses.value[0]?.confirmationStatus, "finalized");
  assert.equal(statuses.value[0]?.err, null);

  const packet = decodeV0Transaction(base.transaction[0]);
  assert.deepEqual(packet.slots.map(slot => getBase58Decoder().decode(slot)), parsed.transaction.signatures);
  assert.equal(parsed.transaction.signatures[0], txId);
  const tables = new Map(packet.message.addressTableLookups?.map(({ lookupTableAddress }, index) =>
    [lookupTableAddress, readLookupTable(fixture.alts.value[index], BigInt(fixture.alts.context.slot))]));
  const wire = await inspectV0Transaction(base.transaction[0], { feePayer: packet.signers[0], signers: packet.signers,
    recentBlockhash: packet.message.lifetimeToken, lookupTables: tables });
  assert.deepEqual(wire.loadedAddresses, base.meta.loadedAddresses);
  assert.deepEqual(wire.accounts.map(({ address: pubkey, signer, writable }) => ({ pubkey, signer, writable })),
    parsed.transaction.message.accountKeys.map(({ pubkey, signer, writable }) => ({ pubkey, signer, writable })));

  const baseEffects = readFinalizedBalanceEffects(base.meta, wire);
  const parsedEffects = readFinalizedBalanceEffects(parsed.meta, wire);
  assert.equal(baseEffects.status, "success");
  assert.equal(baseEffects.feeLamports, "5159");
  assert.deepEqual(baseEffects.changes, parsedEffects.changes);
  assert.equal(baseEffects.changes[0].lamports, "-1564719");
  const [input, output] = baseEffects.changes.slice(1, 3);
  assert.equal(input.tokenBefore?.atoms, "10000000");
  assert.equal(input.tokenAfter?.atoms, "9000000");
  assert.equal(output.tokenBefore, null);
  assert.equal(output.tokenAfter?.atoms, "286420");
  assert.equal(output.lamports, "1559560");

  const display = finalizedWalletEffects(baseEffects, parsedEffects, wire.feePayer);
  assert.ok(display);
  assert.deepEqual(display.sol, { before: baseEffects.changes[0].lamportsBefore, after: baseEffects.changes[0].lamportsAfter });
  assert.deepEqual(display.tokens.map(token => token.address), [input.address, output.address]);
  assert.equal(display.tokens[0].before?.atoms, "10000000");
  assert.equal(display.tokens[0].after?.atoms, "9000000");
  assert.equal(display.tokens[1].before, null);
  assert.equal(display.tokens[1].after?.atoms, "286420");
  const mismatched = { ...parsedEffects, changes: parsedEffects.changes.map((change, i) =>
    i === 0 ? { ...change, lamportsBefore: "1" } : change) };
  assert.equal(finalizedWalletEffects(baseEffects, mismatched, wire.feePayer), undefined);
  const ownerChanged = { ...baseEffects, changes: baseEffects.changes.map((change, i) =>
    i === 1 ? { ...change, tokenAfter: { ...change.tokenAfter!, owner: input.address } } : change) };
  assert.equal(finalizedWalletEffects(ownerChanged, ownerChanged, wire.feePayer), undefined);

  // Check observed economics against the incident's reported bounds. This fixture
  // does not contain the independently stored DeBro approval or its commitments.
  const taker = wire.feePayer;
  const terms = { taker, inputAtoms: "1000000", minimumOutputAtoms: "283556",
    input: { ata: input.address, mint: input.tokenAfter!.mint, tokenProgram: input.tokenAfter!.program, decimals: 6 },
    output: { ata: output.address, mint: output.tokenAfter!.mint, tokenProgram: output.tokenAfter!.program, decimals: 8 } };
  const plan = { setupIndex: 2, routeIndex: 3, setupPayer: taker };
  const actual = managedBalanceEffects(baseEffects, { terms, plan, rentLamports: "1559560", feeLamports: "5159", size: 179 });
  assert.equal(actual.outputCreditAtoms, "286420");
  assert.equal(actual.userNetworkLamports, "5159");
  assert.equal(actual.userSetupLamports, "1559560");
  assert.equal(validateManagedTrace(parsedEffects.innerInstructions, plan, terms, BigInt(1559560), 179), BigInt(286420));
  // An inexact debit or credit below the authorized floor is rejected even
  // though the observed packet itself is internally consistent.
  assert.throws(() => validateManagedTrace(parsedEffects.innerInstructions, plan,
    { ...terms, inputAtoms: "1000001" }, BigInt(1559560), 179), /unexpected-managed-swap-effects/u);
  assert.throws(() => validateManagedTrace(parsedEffects.innerInstructions, plan,
    { ...terms, minimumOutputAtoms: "286421" }, BigInt(1559560), 179), /unexpected-managed-swap-effects/u);
  assert.throws(() => managedBalanceEffects(baseEffects, {
    terms: { ...terms, inputAtoms: "1000001" }, plan, rentLamports: "1559560", feeLamports: "5159", size: 179,
  }), /unexpected-managed-input-debit/u);
});
