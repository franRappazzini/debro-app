import assert from "node:assert/strict";
import { test } from "node:test";
import vercel from "../vercel.json" with { type: "json" };
import { getAddressEncoder, address, type createSolanaRpc } from "@solana/kit";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { deriveIndependentUsdBound, valueInMicrodollars } from "../lib/transactions/financial-limits.mts";
import { availableInvestmentAtoms, canaryPolicy, createCanaryReader, readCanaryConfiguration } from "../lib/transactions/mainnet-canary.mts";
import { mintQuantityRatio } from "../lib/xstocks/mint-amounts.mts";
import { d4aInvestmentPolicy } from "../lib/transactions/investment-execution-policy.mts";
import { createCanaryInvestment } from "../lib/transactions/canary-investment.mts";

const cash = walletNetworks.mainnet;
const stock = verifiedAssets.find(asset => asset.assetId === "aaplx")!;
const now = 1_796_212_800_000;
function env() {
  return {
    DEBRO_ENVIRONMENT: "gecko-mainnet", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "gecko-mainnet",
    NEXT_PUBLIC_DEBRO_CANARY: "true", NEXT_PUBLIC_PRIVY_APP_ID: "fixture-canary", NEXT_PUBLIC_PRIVY_CLIENT_ID: "fixture-client",
    DEBRO_CANARY_ENABLE_BALANCES: "true", DEBRO_CANARY_NETWORK: "mainnet", DEBRO_CANARY_READ_ONLY: "true", DEBRO_CANARY_OWNER_ID: "did:privy:fixture",
    DEBRO_CANARY_WALLET: stock.mint, DEBRO_CANARY_RPC_URL: "https://rpc.example.invalid",
    DEBRO_CANARY_DATABASE_URL: "postgresql://fixture:fixture@database.example.invalid/fixture?sslmode=verify-full",
    DEBRO_CANARY_PRIVY_APP_ID: "fixture-canary", DEBRO_CANARY_PRIVY_APP_SECRET: "fixture",
    DEBRO_CANARY_JUPITER_API_KEY: "fixture", DEBRO_CANARY_COINGECKO_API_KEY: "fixture",
  };
}

test("canary uses explicit server configuration in a branch-scoped Preview and stays inactive", () => {
  assert.equal(readCanaryConfiguration({ VERCEL_GIT_COMMIT_REF: "gecko", NEXT_PUBLIC_CANARY_ENABLED: "true" }), null);
  assert.equal(readCanaryConfiguration(env())?.network, "mainnet");
  for (const patch of [{ VERCEL_ENV: "production" }, { DEBRO_CANARY_NETWORK: "devnet" }, { VERCEL_GIT_COMMIT_REF: "main" },
    { DEBRO_CANARY_READ_ONLY: undefined }, { DEBRO_CANARY_PRIVY_APP_SECRET: undefined },
    { PRIVY_APP_SECRET: "fixture" }, { NEXT_PUBLIC_PRIVY_APP_ID: "wrong-app" },
    { DEBRO_CANARY_RPC_URL: "http://rpc.example.invalid" }, { DEBRO_CANARY_ENABLE_SIGNING: "true" },
    { DEBRO_CANARY_WALLET: "mai4UpkXtgnufcY2ttbBdbaLnxE1ySCMvFyoW7vzNft" }]) {
    assert.throws(() => readCanaryConfiguration({ ...env(), ...patch }));
  }
  assert.throws(() => readCanaryConfiguration({ VERCEL_GIT_COMMIT_REF: "gecko-mainnet" }));
  for (const operation of ["approved", "approval", "reservation", "signing", "execution", "deposits", "withdrawals"] as const) {
    assert.equal(canaryPolicy[operation], false);
  }
});

test("the Preview branch allowlist preserves existing entries and defaults every canary capability off", () => {
  assert.deepEqual(vercel.git.deploymentEnabled, {
    "*": false, main: true, staging: true, development: true, gecko: true, "gecko-mainnet": true,
  });
  const config = { ...env(), DEBRO_CANARY_ENABLE_BALANCES: undefined };
  assert.ok(Object.values(readCanaryConfiguration(config)!.capabilities).every(value => value === false));
  for (const stage of ["APPROVAL", "RESERVATIONS", "SIGNING", "EXECUTION", "DEPOSITS", "WITHDRAWALS"]) {
    assert.throws(() => readCanaryConfiguration({ ...config, [`DEBRO_CANARY_ENABLE_${stage}`]: "true" }),
      /canary-financial-capability-unapproved/u);
  }
  assert.throws(() => readCanaryConfiguration({ ...config, NEXT_PUBLIC_PRIVY_CLIENT_ID: undefined }),
    /missing-canary-configuration:NEXT_PUBLIC_PRIVY_CLIENT_ID/u);
});

test("D4-A requires exact policy selection, protected SHA and an explicit bounded UTC window", async () => {
  const sha = "f".repeat(40);
  const settings = {
    ...env(), DEBRO_CANARY_POLICY_VERSION: "gecko-mainnet-d4a-v1",
    DEBRO_CANARY_READ_ONLY: "false", DEBRO_CANARY_ENABLE_ORDERS: "true",
    DEBRO_CANARY_ENABLE_APPROVAL: "true", DEBRO_CANARY_ENABLE_RESERVATIONS: "true",
    DEBRO_CANARY_ENABLE_SIGNING: "true", DEBRO_CANARY_ENABLE_EXECUTION: "true",
    DEBRO_CANARY_AUDIT_ACCESS: "protected-owner-only", VERCEL_GIT_COMMIT_SHA: sha, APPROVED_GECKO_MAINNET_SHA: sha,
    DEBRO_CANARY_AUTHORIZATION_FROM: new Date(now).toISOString(),
    DEBRO_CANARY_AUTHORIZATION_UNTIL: new Date(now + 30 * 60_000).toISOString(),
  };
  assert.ok(Object.isFrozen(d4aInvestmentPolicy));
  assert.equal(readCanaryConfiguration(settings)?.executionPolicy, d4aInvestmentPolicy);
  assert.equal(readCanaryConfiguration({ ...env(), DEBRO_CANARY_POLICY_VERSION: settings.DEBRO_CANARY_POLICY_VERSION })?.capabilities.execution, false);
  for (const patch of [{ DEBRO_CANARY_POLICY_VERSION: undefined }, { DEBRO_CANARY_POLICY_VERSION: "gecko-mainnet-d4a-v1 " },
    { DEBRO_CANARY_POLICY_VERSION: "gecko-mainnet-d4b-v1" }, { DEBRO_CANARY_POLICY_VERSION: "gecko-mainnet-d4c-v1" },
    { DEBRO_CANARY_AUTHORIZATION_FROM: undefined }, { DEBRO_CANARY_AUTHORIZATION_UNTIL: new Date(now).toISOString() },
    { DEBRO_CANARY_AUTHORIZATION_UNTIL: new Date(now + 30 * 60_000 + 1).toISOString() },
    { DEBRO_CANARY_AUTHORIZATION_FROM: "2026-12-04T00:00:00" }, { APPROVED_GECKO_MAINNET_SHA: undefined },
    { DEBRO_CANARY_AUDIT_ACCESS: "public" }, { VERCEL_GIT_COMMIT_REF: "gecko-mainnet-d4a" },
    { VERCEL_ENV: "production" }, { DEBRO_CANARY_NETWORK: "devnet" }, { NEXT_PUBLIC_PRIVY_APP_ID: "other" },
    { DEBRO_CANARY_READ_ONLY: "true" }, { DEBRO_CANARY_ENABLE_ORDERS: "false" },
    { DEBRO_CANARY_ENABLE_SIGNING_HARNESS: "true" }, { DEBRO_CANARY_ENABLE_DEPOSITS: "true" },
    { DEBRO_CANARY_ENABLE_WITHDRAWALS: "true" }]) assert.throws(() => readCanaryConfiguration({ ...settings, ...patch }));

  const config = readCanaryConfiguration(settings)!;
  let time = now - 1;
  const untouched = new Proxy({}, { get: () => assert.fail("Financial path reached an external dependency") });
  const service = createCanaryInvestment(config, untouched as never, untouched as never, untouched as never,
    async () => assert.fail("Unexpected dispatch"), () => time);
  assert.equal(service.canConfirm(), false);
  time = config.authorizationFrom;
  assert.equal(service.canConfirm(), true);
  time = config.authorizationUntil;
  assert.equal(service.canConfirm(), false);
  for (const operation of [() => service.prepareReview("fixture", config.wallet, "buy", "1000000"),
    () => service.approve("fixture", config.wallet, "id", "commitment"),
    () => service.startSigning("fixture", config.wallet, "id"),
    () => service.submit("fixture", config.wallet, "id", "packet")]) {
    await assert.rejects(operation, /inactive-canary-policy/u);
  }
});

test("unassociated, wrong-user, selected-wallet and expired sessions cannot reach balance RPC", async () => {
  const config = readCanaryConfiguration(env())!;
  const rpc = { getGenesisHash: () => assert.fail("Unexpected RPC request") } as unknown as ReturnType<typeof createSolanaRpc>;
  const verify = async () => ({ userId: config.ownerId, sessionId: "fixture", expiresAt: now / 1000 + 10 });
  const opts = { now: () => now, rpc, verify, associated: async () => [config.wallet] };
  const held = async () => assert.fail("Unexpected reservation observation");
  for (const patch of [{ associated: async () => [] },
    { verify: async () => ({ ...await verify(), userId: "did:privy:other" }) },
    { verify: async () => ({ ...await verify(), sessionId: "" }) },
    { verify: async () => ({ ...await verify(), expiresAt: now / 1000 }) }]) {
    const reader = createCanaryReader(config, held, { ...opts, ...patch });
    await assert.rejects(reader.balance("synthetic-session", config.wallet), /wallet_not_associated|authentication_failed|session_expired/);
  }
  const reader = createCanaryReader(config, held, opts);
  await assert.rejects(reader.balance("synthetic-session", cash.usdcMint), /wallet_selection_mismatch/);
});

test("Devnet cannot satisfy Mainnet balance evidence and reservations preserve exact Sell Max", async () => {
  const config = readCanaryConfiguration(env())!;
  const rpc = { getGenesisHash: () => ({ send: async () => walletNetworks.devnet.genesis }),
    getMultipleAccounts: () => assert.fail("Wrong cluster must be rejected first") } as unknown as ReturnType<typeof createSolanaRpc>;
  const reader = createCanaryReader(config, async () => "0", { rpc,
    verify: async () => ({ userId: config.ownerId, sessionId: "fixture", expiresAt: now / 1000 + 10 }),
    associated: async () => [config.wallet], now: () => now });
  await assert.rejects(reader.balance("synthetic-session", config.wallet), /balance_network/);
  assert.equal(availableInvestmentAtoms("18446744073709551615", "2"), "18446744073709551613");
  assert.equal(availableInvestmentAtoms("101", "2", 50), "49");
  assert.equal(availableInvestmentAtoms("10", "11"), "0");
});

test("valuation binds exact mint and scaled units, rejects provider, stale, missing, depeg and disagreements", () => {
  const mint = { cluster: "mainnet" as const, mint: stock.mint, tokenProgram: stock.tokenProgram, decimals: stock.decimals,
    clock: { unixTimestamp: BigInt(now / 1000), slot: BigInt(1), observedAt: now, validUntil: now + 30_000 },
    validUntil: now + 30_000, multiplier: 1.25, scaled: true };
  const first = { source: "independent-a", network: "mainnet" as const, mint: stock.mint,
    units: "scaled-mint-unit" as const, observedAt: now, lowerMicrodollars: "100000000", upperMicrodollars: "100100000" };
  const second = { ...first, source: "independent-b", upperMicrodollars: "100200000" };
  const input = { mint, now, observations: [first, second], requiredSources: [first.source, second.source] as const, maximumDeviationBps: 100 };
  const bound = deriveIndependentUsdBound(input);
  const quantity = mintQuantityRatio("100000000", mint, now);
  const expected = BigInt(second.upperMicrodollars) * quantity.numerator / quantity.denominator;
  assert.equal(valueInMicrodollars({ mint: mint.mint, atoms: "100000000" }, new Map([[mint.mint, bound]]), now), expected);
  for (const payload of [
    { observations: [] }, { observations: [first, first] }, { observations: [{ ...first, mint: cash.usdcMint }, second] },
    { observations: [{ ...first, observedAt: now - 60_001 }, second] }, { observations: [{ ...first, observedAt: now + 1 }, second] },
    { observations: [{ ...first, upperMicrodollars: "999000000" }, second] },
    { mint: { ...mint, cluster: "devnet" } },
    { requiredSources: ["jupiter", second.source] },
  ]) assert.throws(() => deriveIndependentUsdBound({ ...input, ...payload } as typeof input), /valuation/);
  assert.throws(() => deriveIndependentUsdBound({ ...input,
    mint: { ...mint, mint: cash.usdcMint, tokenProgram: cash.usdcProgram, decimals: 6, scaled: false, multiplier: 1 },
    observations: [first, second].map(row => ({ ...row, mint: cash.usdcMint, lowerMicrodollars: "980000", upperMicrodollars: "982000" })),
    usdcPolicy: { minimumMicrodollars: "995000", maximumMicrodollars: "1005000" },
  }), /valuation-discrepancy/);
});

test("selected-wallet raw balance verifies matching parsed and binary accounts and subtracts journal holds", async () => {
  const config = readCanaryConfiguration(env())!;
  const data = Buffer.alloc(165);
  data.set(getAddressEncoder().encode(address(cash.usdcMint)));
  data.set(getAddressEncoder().encode(config.wallet), 32);
  data.writeBigUInt64LE(BigInt(1001), 64);
  data[108] = 1;
  const binary = { data: [data.toString("base64"), "base64"], owner: cash.usdcProgram, executable: false };
  const token = { owner: cash.usdcProgram, executable: false, data: { program: "spl-token", parsed: {
    type: "account", info: { mint: String(cash.usdcMint), owner: config.wallet, state: "initialized", tokenAmount: { amount: "1001", decimals: 6 } },
  } } };
  const mint = (owner: string, decimals: number, program: string) => ({ owner, executable: false,
    data: { program, space: 82, parsed: { type: "mint", info: { decimals, isInitialized: true } } } });
  const slot = BigInt(10_000);
  const clock = { owner: "Sysvar1111111111111111111111111111111111111", executable: false,
    data: { parsed: { type: "clock", info: { slot, unixTimestamp: now / 1000 } } } };
  const rpc = {
    getGenesisHash: () => ({ send: async () => cash.genesis }),
    getMultipleAccounts: (_keys: string[], options: { encoding: string }) => ({ send: async () => ({
      context: { slot }, value: options.encoding === "base64" ? [binary, null] :
        [token, null, mint(cash.usdcProgram, 6, "spl-token"), mint(stock.tokenProgram, stock.decimals, "spl-token-2022"), clock],
    }) }),
  } as unknown as ReturnType<typeof createSolanaRpc>;
  let reads = 0;
  const reader = createCanaryReader(config, async scope => {
    assert.equal(scope.environment, "gecko-mainnet");
    assert.equal(scope.network, "mainnet");
    return reads++ === 0 ? "101" : "0";
  }, { rpc, now: () => now,
    verify: async () => ({ userId: config.ownerId, sessionId: "fixture", expiresAt: now / 1000 + 10 }),
    associated: async () => [config.wallet] });
  const result = await reader.balance("synthetic-session", config.wallet);
  assert.equal(result.usdc.atoms, "1001");
  assert.equal(result.usdc.availableAtoms, "900");
  assert.equal(result.xstock.availableAtoms, "0");
  assert.equal(result.eligibleForExecution, false);
  token.data.parsed.info.mint = walletNetworks.devnet.usdcMint;
  await assert.rejects(reader.balance("synthetic-session", config.wallet), /balance_accounts/);
});
