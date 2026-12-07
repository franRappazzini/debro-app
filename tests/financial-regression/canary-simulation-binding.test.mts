import assert from "node:assert/strict";
import { test } from "node:test";
import { openCanaryStorage } from "../../lib/transactions/canary-storage.mts";
import { canaryAsset } from "../../lib/transactions/mainnet-canary.mts";
import { d4aInvestmentPolicy } from "../../lib/transactions/investment-execution-policy.mts";
import { investmentCosts } from "../../lib/transactions/investment-costs.mts";
import { canonicalDigest, digest } from "../../lib/transactions/reconciliation.mts";
import { approvalProjection, approvalProjectionCommitment, verifyApprovalSeal, verifyRefreshedSimulation,
  type ApprovalProjectionInput, type RefreshedSimulation } from "../../lib/transactions/canary-consent.mts";
import { walletNetworks } from "../../lib/portfolio/networks.mts";
import { appId, createDatabase, enroll, fixtureOrder, key, makePacket, now } from "./fixtures.mts";

const enabled = Boolean(process.env.DEBRO_TEST_POSTGRES_SOCKET);
const policy = d4aInvestmentPolicy;

/**
 * A direct D4-A buy review whose persisted execution payload is complete
 * enough for the storage authorization checks. The refreshed simulation is
 * supplied separately so each test can vary exactly one property.
 */
function executableOrder(fixture: ReturnType<typeof fixtureOrder>) {
  const costs = investmentCosts({
    signature: { payer: "market-maker", lamports: "5000" },
    priority: { payer: "market-maker", lamports: "159" },
    setup: { payer: "market-maker", lamports: "1559560" },
    temporaryFunding: { payer: null, lamports: "0" },
    temporaryRefund: { payer: null, lamports: "0" },
    reportedSetupLamports: "1559560",
    tradingFee: { payer: "taker", recipient: null, rateBps: 1, feeMint: walletNetworks.mainnet.usdcMint,
      platformRateBps: null, platformAtoms: null, totalAtoms: null },
    nativeAvailable: "50000000",
    minimumResidual: "1000000",
  });
  const inspection = fixture.order.inspection as unknown as { messageCommitment: string };
  const settlement = { balanceEffectCommitment: fixture.effects.balanceEffectCommitment,
    cpiCommitment: fixture.effects.cpiCommitment, feeLamports: "5000" };
  const candidate = {
    profile: "jupiterz-investment-v0" as const, router: "jupiterz" as const, route: {},
    requestedSlippageBps: 0, returnedSlippageBps: 0, priceImpactBps: 0, priceImpactFavorable: true,
    simulatedOutputAtoms: "286420", verification: "simulated" as const,
    inputMint: walletNetworks.mainnet.usdcMint, outputMint: canaryAsset.mint,
    inputAtoms: "1000000", expectedOutputAtoms: "286420", minimumOutputAtoms: "286420",
    costs, observedAt: now, expiresAt: now + 30_000, rpcSlot: "200",
    messageCommitment: inspection.messageCommitment, balanceEffectCommitment: settlement.balanceEffectCommitment,
    blockhashSlot: "200", providerLastValidBlockHeight: null, nativeOutput: false, eligibleForExecution: false as const,
  };
  const order = {
    ...fixture.order,
    policy: policy.version,
    inspection: { ...fixture.order.inspection, settlement },
    execution: {
      leg: { kind: "direct" as const, totalBudgetAtoms: "1000000" },
      verified: { candidate, raw: { requestId: fixture.order.providerRequestId, transaction: fixture.order.transaction }, settlement },
      policyCommitment: digest(policy), requestInputAtoms: "1000000",
      authorization: undefined, managedSaleAuthorization: undefined, presentation: {},
    },
  } as unknown as typeof fixture.order;
  return { ...fixture, order, inspection };
}

function simulation(fixture: ReturnType<typeof executableOrder>,
  overrides: Partial<RefreshedSimulation> = {}): RefreshedSimulation {
  return {
    messageCommitment: fixture.inspection.messageCommitment,
    transactionCommitment: canonicalDigest(fixture.order.transaction),
    balanceEffectCommitment: fixture.effects.balanceEffectCommitment,
    cpiCommitment: fixture.effects.cpiCommitment,
    inputDebitAtoms: "1000000",
    outputCreditAtoms: "286420",
    minimumOutputAtoms: "286420",
    slot: "200",
    observedAt: now,
    costs: { feeLamports: "5000", rentLamports: "1559560",
      userPayableAdditionalLamports: "0", tradingRateBps: 1 },
    ...overrides,
  };
}

async function setup(t: { after: (fn: () => unknown) => void }, label: string) {
  const db = await createDatabase(label);
  t.after(() => db.close());
  await db.apply();
  await enroll(db.sql);
  const storage = await openCanaryStorage(db.sql, appId, () => now);
  const wallet = key(3);
  const { packet, messageCommitment } = makePacket([key(2), wallet]);
  const fixture = executableOrder(fixtureOrder({ wallet, spendAccount: key(30), packet, messageCommitment,
    providerRequestId: `${label}-request` }));
  const review = await storage.saveReview(fixture.order, `${label}-order`);
  return { db, storage, fixture, review };
}

test("approval rejects a missing refreshed simulation for executable consent", { skip: !enabled }, async t => {
  const { storage, fixture, review } = await setup(t, "sim_missing");
  await assert.rejects(storage.reserveApproved(fixture.owner, review.operationId, review.commitment,
    fixture.balance, now + 60_000, policy), /canary-refreshed-simulation-required/u);
});

test("approval rejects stale refreshed simulation evidence", { skip: !enabled }, async t => {
  const { storage, fixture, review } = await setup(t, "sim_stale");
  await assert.rejects(storage.reserveApproved(fixture.owner, review.operationId, review.commitment,
    fixture.balance, now + 60_000, policy, false, simulation(fixture, { observedAt: now + 30_001 })),
  /stale-canary-simulation/u);
});

test("approval rejects altered refreshed debit or credit", { skip: !enabled }, async t => {
  const { storage, fixture, review } = await setup(t, "sim_altered");
  for (const [overrides, expected] of [
    [{ inputDebitAtoms: "999999" }, /altered-canary-simulation/u],
    [{ outputCreditAtoms: "1" }, /altered-canary-simulation/u],
    [{ minimumOutputAtoms: "1" }, /altered-canary-simulation/u],
    [{ costs: { feeLamports: "5000", rentLamports: "1559560",
      userPayableAdditionalLamports: "1", tradingRateBps: 1 } }, /changed-canary-simulation-costs/u],
  ] as const) {
    await assert.rejects(storage.reserveApproved(fixture.owner, review.operationId, review.commitment,
      fixture.balance, now + 60_000, policy, false, simulation(fixture, overrides)), expected);
  }
});

test("approval rejects simulation evidence for another transaction or effect", { skip: !enabled }, async t => {
  const { storage, fixture, review } = await setup(t, "sim_mismatch");
  for (const overrides of [{ messageCommitment: "f".repeat(64) }, { transactionCommitment: "f".repeat(64) },
    { balanceEffectCommitment: "f".repeat(64) }, { cpiCommitment: "f".repeat(64) }]) {
    await assert.rejects(storage.reserveApproved(fixture.owner, review.operationId, review.commitment,
      fixture.balance, now + 60_000, policy, false, simulation(fixture, overrides)),
    /changed-canary-simulation/u);
  }
});

test("approval rejects refreshed costs above the approved policy limits", { skip: !enabled }, async t => {
  const { storage, fixture, review } = await setup(t, "sim_cost_limits");
  const base = simulation(fixture).costs;
  for (const [overrides, expected] of [
    [{ costs: { ...base, feeLamports: "18001" } }, /policy_network_fee/u],
    [{ costs: { ...base, rentLamports: "1559561" } }, /policy_rent/u],
  ] as const) {
    await assert.rejects(storage.reserveApproved(fixture.owner, review.operationId, review.commitment,
      fixture.balance, now + 60_000, policy, false, simulation(fixture, overrides)), expected);
  }
});

test("the append-only seal binds the refreshed simulation for later boundaries", { skip: !enabled }, async t => {
  const { db, storage, fixture, review } = await setup(t, "sim_bound");
  const refreshed = simulation(fixture);
  await storage.reserveApproved(fixture.owner, review.operationId, review.commitment,
    fixture.balance, now + 60_000, policy, false, refreshed);
  const [seal] = await db.sql<{ projection: { simulation: RefreshedSimulation } }[]>`
    SELECT projection FROM debro_transactions.canary_approval_seals WHERE review_id = ${review.operationId}
  `;
  assert.deepEqual(seal.projection.simulation, refreshed);
  // The signing boundary re-derives the projection from the stored seal.
  await storage.startSigning(fixture.owner, review.operationId, review.commitment);
  const [intent] = await db.sql<{ status: string }[]>`
    SELECT status FROM debro_transactions.intents WHERE id = ${review.operationId}
  `;
  assert.equal(intent.status, "signing");
});

test("approval rejects an excessively old refreshed observation", { skip: !enabled }, async t => {
  const { storage, fixture, review } = await setup(t, "sim_freshness");
  await assert.rejects(storage.reserveApproved(fixture.owner, review.operationId, review.commitment,
    fixture.balance, now + 60_000, policy, false, simulation(fixture, { observedAt: now - 30_001, slot: "199" })),
  /stale-canary-simulation/u);
});

test("a retried approval stays idempotent against the sealed simulation", { skip: !enabled }, async t => {
  const { storage, fixture, review } = await setup(t, "sim_replay");
  assert.equal((await storage.reserveApproved(fixture.owner, review.operationId, review.commitment,
    fixture.balance, now + 60_000, policy, false, simulation(fixture))).status, "prepared");
  // The caller re-derives a fresh observation on retry; replay must authenticate
  // the sealed one and return the durable status instead of rejecting or
  // re-applying the freshness window.
  for (const replay of [{ observedAt: now + 1, slot: "201" }, { observedAt: now - 60_000, slot: "199" }]) {
    assert.equal((await storage.reserveApproved(fixture.owner, review.operationId, review.commitment,
      fixture.balance, now + 60_000, policy, false, simulation(fixture, replay))).status, "prepared");
  }
});

test("seal verification rejects a removed or tampered stored simulation", () => {
  const terms = {
    direction: "buy" as const, inputMint: walletNetworks.mainnet.usdcMint, outputMint: canaryAsset.mint,
    inputAtoms: "1000000", expectedOutputAtoms: "286420", minimumOutputAtoms: "286420",
    policy: "test-policy", providerRequestId: "test-request", messageCommitment: "a".repeat(64),
    costs: { userPayableAdditionalLamports: "0", tradingRateBps: 1 },
  };
  const refreshed: RefreshedSimulation = {
    messageCommitment: terms.messageCommitment, transactionCommitment: "b".repeat(64),
    balanceEffectCommitment: "c".repeat(64), cpiCommitment: "d".repeat(64),
    inputDebitAtoms: "1000000", outputCreditAtoms: "286420", minimumOutputAtoms: "286420",
    slot: "200", observedAt: now,
    costs: { feeLamports: "5000", rentLamports: "0", userPayableAdditionalLamports: "0", tradingRateBps: 1 },
  };
  const input: ApprovalProjectionInput = {
    environment: "gecko-mainnet", reviewId: "review", reviewCommitment: "e".repeat(64), intentId: "intent",
    userId: "user", sessionId: "session", wallet: "wallet", network: "mainnet", terms, origin: null,
    effectCommitment: refreshed.balanceEffectCommitment, cpiCommitment: refreshed.cpiCommitment,
    expiresAt: now + 30_000, transactionCommitment: refreshed.transactionCommitment, bounds: null,
    simulation: refreshed,
  };
  const projection = approvalProjection(input) as Record<string, unknown>;
  const seal = {
    review_id: input.reviewId, intent_id: input.intentId, commitment: input.reviewCommitment,
    projection_commitment: approvalProjectionCommitment(input), authorization: null,
    managed_sale_authorization: null, policy_commitment: null, message_commitment: terms.messageCommitment,
    effect_commitment: input.effectCommitment, sealed_at_ms: now + 1, projection,
  };
  verifyApprovalSeal(input, seal);
  const withoutSimulation = { ...projection };
  delete withoutSimulation.simulation;
  assert.throws(() => verifyApprovalSeal({ ...input, simulation: undefined },
    { ...seal, projection: withoutSimulation }), /changed-canary-approval/u);
  assert.throws(() => verifyApprovalSeal({ ...input, simulation: undefined },
    { ...seal, projection: { ...projection, simulation: { ...refreshed, outputCreditAtoms: "1" } } }),
  /altered-canary-simulation/u);
});

test("the refreshed observation cannot select or downgrade the approved profile", () => {
  const fee = { rateBps: 10, platformRateBps: 10, mint: "usdc", tokenProgram: "token",
    destination: "fee-account", instructionRateBps: 10 };
  const terms = { direction: "sell" as const, inputMint: "stock", outputMint: "usdc", inputAtoms: "286420",
    expectedOutputAtoms: "993403", minimumOutputAtoms: "983468", policy: "test", providerRequestId: "request",
    messageCommitment: "message", costs: { userPayableAdditionalLamports: "0", tradingRateBps: 10 } };
  const simulation: RefreshedSimulation = { messageCommitment: "message", transactionCommitment: "transaction",
    balanceEffectCommitment: "effect", cpiCommitment: "cpi", inputDebitAtoms: "286420", outputCreditAtoms: "993403",
    minimumOutputAtoms: "983468", slot: "1", observedAt: now,
    costs: { feeLamports: "5000", rentLamports: "0", userPayableAdditionalLamports: "0", tradingRateBps: 10 } };
  const input: ApprovalProjectionInput = { environment: "test", reviewId: "review", reviewCommitment: "review",
    intentId: "intent", userId: "user", sessionId: "session", wallet: "wallet", network: "mainnet", terms,
    origin: null, effectCommitment: "effect", cpiCommitment: "cpi", expiresAt: now + 1000,
    transactionCommitment: "transaction", bounds: null };
  verifyRefreshedSimulation(input, simulation);
  assert.throws(() => verifyRefreshedSimulation(input, { ...simulation, managed: {} as NonNullable<RefreshedSimulation["managed"]> }),
    /changed-canary-simulation-profile/u);
  const reviewedManaged = { terms: { fee } } as NonNullable<ApprovalProjectionInput["reviewedManaged"]>;
  assert.throws(() => verifyRefreshedSimulation({ ...input, reviewedManaged }, simulation),
    /changed-canary-simulation-profile/u);
});
