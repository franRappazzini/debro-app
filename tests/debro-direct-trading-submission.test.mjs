import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { explicitDevnetTradingActivation } from "../lib/debro-direct/trading-activation.mts";

const source = ts.transpileModule(
  readFileSync(new URL("../lib/debro-direct/trading-server.mts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

function harness({ enabled = true, valid = true, established = true, simulationFails = false,
  simulationCode = null, initial, observed = () => ({ status: "finalized", expired: false }), reconciled = () => null } = {}) {
  const owner = { userId: "owner", wallet: "payer" };
  const calls = [];
  const preparation = { unsigned: "stored unsigned", review: { wallet: "payer" } };
  let row = initial ?? { id: "fixture", status: "prepared", preparation };
  let code = simulationCode;
  class TradeSimulationError extends Error {
    constructor(value) { super(value); this.code = value; }
  }
  const compiled = { exports: {} };
  const ledger = {
    current: async () => row,
    discard: async (givenOwner, id) => {
      assert.equal(givenOwner, owner);
      assert.equal(id, row.id);
      calls.push("review discarded");
      if (row.status !== "prepared" && row.status !== "signing") return null;
      row = { ...row, status: "failed" };
      return row;
    },
    beginSigning: async () => {
      if (row.status !== "prepared") {
        calls.push("grant blocked");
        return null;
      }
      calls.push("grant committed");
      row = { ...row, status: "signing" };
      return row;
    },
    beginSubmission: async (_owner, _id, signature) => {
      assert.equal(signature, "verified signature");
      calls.push("signature committed");
      if (!established) return null;
      row = { ...row, signature, status: "pending" };
      return row;
    },
    settle: async (_owner, id, signature, result) => {
      if (row.id !== id || row.signature !== signature || row.status !== "pending") return null;
      calls.push("settled");
      row = { ...row, status: result.status };
      return row;
    },
    reserveReview: async (givenOwner, prepared) => {
      assert.equal(givenOwner, owner);
      calls.push("review reserved");
      return { id: "follow-up", status: "prepared", preparation: prepared };
    },
  };
  const rpc = { sendTransaction: (input, options) => {
    calls.push(input);
    assert.equal(options.skipPreflight, false);
    return { send: async () => { throw new Error("ambiguous network failure"); } };
  } };
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, Error, BigInt, AbortSignal,
    process: { env: {
      DEBRO_DIRECT_TRADING_ACTIVATION: enabled ? "dev3-devnet" : "",
      DEBRO_DIRECT_TRADING_DATABASE_URL: "fixture",
      VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "dev3",
    } },
    require(name) {
      if (name === "server-only") return {};
      if (name.includes("database-config")) return {};
      if (name.includes("trading-activation")) return { explicitDevnetTradingActivation };
      if (name.includes("trading-ledger")) return { publicTrade: value => value };
      if (name.includes("trading-plan")) return { tradeCommitment: "confirmed" };
      if (name.includes("trading-wire")) return { verifiedTradeSignature: () => {
        calls.push("local verification");
        return valid ? "verified signature" : null;
      } };
      if (name.includes("trading-chain")) return {
        checkedTradeRpc: async () => ({ rpc, minContextSlot: 100n }),
        TradeSimulationError,
        simulateTrade: async (...args) => {
          assert.equal(args.length, 4);
          assert.equal(args[2], preparation);
          calls.push(preparation.unsigned);
          if (code) throw new TradeSimulationError(code);
          if (simulationFails) throw new Error("simulation failed");
        },
        readSignatureProgress: async (_signature, lastValidBlockHeight) => observed(lastValidBlockHeight),
        reconcileTrade: async () => { calls.push("reconcile"); return reconciled(); },
        prepareTrade: async (wallet, intent, slot) => {
          assert.equal(wallet, owner.wallet);
          calls.push(slot);
          return { review: { wallet, intent } };
        },
      };
      throw new Error("Unexpected import " + name);
    },
  });
  return {
    calls,
    row: () => row,
    setSimulationCode: (value) => { code = value; },
    grant: () => compiled.exports.grantSigning(ledger, owner, row.id),
    submit: () => compiled.exports.submitSignedTrade(ledger, owner, row.id, "signed wire"),
    status: () => compiled.exports.readTradeStatus(ledger, owner, row.id),
    followUp: () => compiled.exports.prepareSetupFollowUp(ledger, owner, row.id),
  };
}

test("signed wire first leaves the server after verified signature is journaled; uncertain retries reconcile only", async () => {
  const test = harness();
  await test.grant();
  assert.equal((await test.submit()).status, "pending");
  assert.equal((await test.submit()).status, "pending");
  assert.deepEqual(test.calls, [
    "stored unsigned", "grant committed", "stored unsigned", "local verification", "signature committed", "signed wire", "reconcile",
  ]);
});

test("gates, unsuccessful simulation, invalid signature and lost journal CAS prevent wire disclosure", async () => {
  const disabled = harness({ enabled: false });
  await assert.rejects(disabled.grant(), /trading-disabled/);
  await assert.rejects(disabled.submit(), /trading-disabled/);
  assert.deepEqual(disabled.calls, []);

  const failed = harness({ simulationFails: true });
  await assert.rejects(failed.grant(), /simulation failed/);
  assert.deepEqual(failed.calls, ["stored unsigned"]);

  const invalid = harness({ valid: false });
  await invalid.grant();
  await assert.rejects(invalid.submit(), /invalid-signature/);
  assert.deepEqual(invalid.calls, ["stored unsigned", "grant committed", "stored unsigned", "local verification"]);

  const competing = harness({ established: false });
  await competing.grant();
  await competing.submit();
  assert.equal(competing.calls.includes("signed wire"), false);
});

test("an expired review is discarded and reported as review-unavailable before signing", async () => {
  const expired = harness({ simulationCode: "blockhash-expired" });
  await assert.rejects(expired.grant(), /review-unavailable/);
  assert.equal(expired.row().status, "failed");
  assert.deepEqual(expired.calls, ["stored unsigned", "review discarded"]);
});

test("a non-expiry simulation error fails closed without releasing the review", async () => {
  const failed = harness({ simulationCode: "simulation-failed" });
  await assert.rejects(failed.grant(), /simulation-failed/);
  assert.equal(failed.row().status, "prepared");
  assert.equal(failed.calls.includes("review discarded"), false);
});

test("an expired signing review is never submitted after the wallet signed", async () => {
  const expired = harness();
  await expired.grant();
  expired.setSimulationCode("blockhash-expired");
  await assert.rejects(expired.submit(), /review-unavailable/);
  assert.equal(expired.row().status, "failed");
  assert.equal(expired.calls.includes("signed wire"), false);
  assert.equal(expired.calls.includes("local verification"), false);
  assert.equal(expired.calls.includes("signature committed"), false);
});

test("repeated clicks grant once and replayed submissions reconcile without resending", async () => {
  const repeated = harness();
  const grants = await Promise.allSettled([repeated.grant(), repeated.grant(), repeated.grant()]);
  assert.equal(grants.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(repeated.calls.filter(call => call === "grant committed").length, 1);
  assert.equal(await (await repeated.submit()).status, "pending");
  assert.equal((await repeated.submit()).status, "pending");
  assert.equal(repeated.calls.filter(call => call === "signed wire").length, 1);
  assert.equal(repeated.calls.filter(call => call === "reconcile").length, 1);
});

test("finalized fallback Setup uses the owned original intent and verified slot", async () => {
  const intent = { operation: "fill", order: "fixture-order", side: "ask", price: "2000", lots: "3" };
  const preparation = { review: { intent: { operation: "setup" }, atomicFallback: "wire-limit" },
    followUp: intent, finalizedSlot: "123" };
  const initial = { id: "setup", status: "finalized", signature: "setup-signature", preparation };
  const fresh = harness({ initial });
  const review = await fresh.followUp();
  assert.equal(review.preparation.review.intent, intent);
  assert.equal(review.preparation.setupId, initial.id);
  assert.deepEqual(fresh.calls, [123n, "review reserved"]);

  const legacy = harness({ initial: { ...initial, preparation: { ...preparation, finalizedSlot: undefined } },
    reconciled: () => ({ status: "finalized", finalizedSlot: "120" }) });
  assert.equal((await legacy.followUp()).status, "prepared");
  assert.deepEqual(legacy.calls, ["reconcile", 120n, "review reserved"]);
  await assert.rejects(harness({ initial: { ...initial, status: "pending" } }).followUp(), /review-unavailable/u);
  await assert.rejects(harness({ initial: { ...initial, preparation: {
    ...preparation, review: { intent: { operation: "setup" } },
  } } }).followUp(), /review-unavailable/u, "an ordinary setup never grants a second approval");
});

test("pending, unavailable, confirmed and finalized evidence are distinct from settlement", async () => {
  let observation;
  let evidence;
  const initial = { id: "fixture", status: "pending", preparation: {}, signature: "signature" };
  const test = harness({ initial, observed: () => {
    if (observation === "outage") throw new Error("temporary unavailable");
    return { status: observation, expired: false };
  }, reconciled: () => evidence });
  assert.equal((await test.status()).status, "pending");
  observation = "outage";
  assert.equal((await test.status()).chainStatus, "unavailable");
  observation = "confirmed";
  assert.equal((await test.status()).chainStatus, "confirmed");
  assert.deepEqual(test.calls, []);
  observation = "finalized";
  const delayed = await test.status();
  assert.equal(delayed.status, "pending");
  assert.equal(delayed.chainStatus, "verifying");
  evidence = { status: "finalized", finalizedSlot: "123" };
  const results = await Promise.all([test.status(), test.status()]);
  assert.ok(results.every(result => result.status === "finalized"));
  assert.equal(test.calls.filter(call => call === "settled").length, 1);
  const failed = harness({ initial, reconciled: () => ({ status: "failed" }) });
  assert.equal((await failed.status()).status, "failed");
});

test("a signature that never reached a validator releases its wallet only after blockhash expiry", async () => {
  const initial = { id: "fixture", status: "pending", preparation: { lastValidBlockHeight: "100" }, signature: "signature" };
  const live = harness({ initial, observed: () => ({ status: null, expired: false }) });
  assert.equal((await live.status()).status, "pending");
  assert.deepEqual(live.calls, []);

  const expired = harness({ initial, observed: height => {
    assert.equal(height, "100");
    return { status: null, expired: true };
  } });
  const result = await expired.status();
  assert.equal(result.status, "failed");
  assert.deepEqual(expired.calls, ["settled"]);
  assert.equal((await expired.status()).status, "failed");
  assert.equal(expired.calls.filter(call => call === "settled").length, 1, "settlement is exactly once");
});
