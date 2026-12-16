import assert from "node:assert/strict";
import { test } from "node:test";
import vercel from "../vercel.json" with { type: "json" };
import { getAddressEncoder, address, type createSolanaRpc } from "@solana/kit";
import { associatedWalletKinds } from "../lib/portfolio/wallets.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { deriveIndependentUsdBound, valueInMicrodollars } from "../lib/transactions/financial-limits.mts";
import { availableInvestmentAtoms, createCanaryReader, readCanaryConfiguration } from "../lib/transactions/mainnet-canary.mts";
import { mintQuantityRatio } from "../lib/xstocks/mint-amounts.mts";
import { createCanaryInvestment } from "../lib/transactions/canary-investment.mts";

const cash = walletNetworks.mainnet;
const stock = verifiedAssets.find(asset => asset.assetId === "aaplx")!;
const now = 1_796_212_800_000;
function env() {
  return {
    DEBRO_ENVIRONMENT: "gecko-mainnet", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "gecko-mainnet",
    NEXT_PUBLIC_DEBRO_CANARY: "true", NEXT_PUBLIC_PRIVY_APP_ID: "fixture-canary", NEXT_PUBLIC_PRIVY_CLIENT_ID: "fixture-client",
    DEBRO_CANARY_NETWORK: "mainnet", DEBRO_CANARY_RPC_URL: "https://rpc.example.invalid",
    DEBRO_CANARY_DATABASE_URL: "postgresql://fixture:fixture@database.example.invalid/fixture?sslmode=verify-full",
    DEBRO_CANARY_PRIVY_APP_ID: "fixture-canary", DEBRO_CANARY_PRIVY_APP_SECRET: "fixture",
    DEBRO_CANARY_JUPITER_API_KEY: "fixture", DEBRO_CANARY_COINGECKO_API_KEY: "fixture",
  };
}

test("persistent trading uses one fail-closed switch inside the protected Mainnet Preview", async () => {
  assert.equal(readCanaryConfiguration({ VERCEL_GIT_COMMIT_REF: "gecko" }), null);
  assert.equal(readCanaryConfiguration(env())?.tradingEnabled, false);
  const settings = { ...env(), DEBRO_CANARY_AUDIT_ACCESS: "protected-owner-only", DEBRO_MAINNET_TRADING_ENABLED: "true" };
  assert.equal(readCanaryConfiguration(settings)?.tradingEnabled, true);
  for (const patch of [
    { VERCEL_ENV: "production" }, { VERCEL_GIT_COMMIT_REF: "staging" }, { DEBRO_CANARY_NETWORK: "devnet" },
    { DEBRO_CANARY_PRIVY_APP_SECRET: undefined }, { PRIVY_APP_SECRET: "fixture" }, { NEXT_PUBLIC_PRIVY_APP_ID: "wrong-app" },
    { NEXT_PUBLIC_PRIVY_CLIENT_ID: undefined }, { DEBRO_CANARY_RPC_URL: "http://rpc.example.invalid" },
    { DEBRO_CANARY_AUDIT_ACCESS: undefined }, { DEBRO_MAINNET_TRADING_ENABLED: "yes" },
  ]) assert.throws(() => readCanaryConfiguration({ ...settings, ...patch }));
  assert.deepEqual(vercel.git.deploymentEnabled, {
    "*": false, main: true, staging: true, development: true, gecko: true, "gecko-mainnet": true,
  });
  const config = readCanaryConfiguration(env())!;
  const service = createCanaryInvestment(config, createCanaryReader(config, async () => "0"), {} as never, {} as never);
  assert.equal(service.canConfirm(), false);
  await assert.rejects(service.prepareReview("fixture", stock.mint, stock, "buy", "1000000"), /orders_disabled/u);
  await assert.rejects(service.approve("fixture", stock.mint, "id", "commitment"), /mainnet-trading-disabled/u);
  await assert.rejects(service.startSigning("fixture", stock.mint, "id"), /mainnet-trading-disabled/u);
  await assert.rejects(service.submit("fixture", stock.mint, "id", "packet"), /mainnet-trading-disabled/u);
});

test("the verified selected Solana address alone determines the new-order wallet kind", async () => {
  const userId = "did:privy:fixture";
  const embedded = { type: "wallet", chain_type: "solana", address: stock.mint,
    wallet_client: "privy", wallet_client_type: "privy", connector_type: "embedded" };
  const external = { type: "wallet", chain_type: "solana", address: cash.usdcMint, wallet_client: "unknown" };
  const linked = [embedded, external, { type: "google_oauth" }];
  const reader = createCanaryReader(readCanaryConfiguration(env())!, async () => "0", {
    now: () => now, verify: async () => ({ userId, sessionId: "fixture", expiresAt: now / 1000 + 10 }),
    associated: async id => associatedWalletKinds({ id: userId, linked_accounts: linked }, id),
  });
  assert.equal((await reader.authorize("token", embedded.address)).walletKind, "embedded");
  assert.equal((await reader.authorize("token", external.address)).walletKind, "external");
  linked.push({ ...external, wallet_client_type: "another-wallet", connector_type: "injected" });
  assert.equal((await reader.authorize("token", external.address)).walletKind, "external");
  linked.push({ ...embedded, address: external.address });
  assert.equal((await reader.authorize("token", external.address)).walletKind, null);
  assert.equal((await reader.authorize("token", embedded.address)).walletKind, "embedded");
  for (const wallet of [{ ...embedded, connector_type: "injected" }, { ...external, wallet_client_type: "privy" },
    { ...external, wallet_client: undefined }]) {
    assert.equal(associatedWalletKinds({ id: userId, linked_accounts: [wallet] }, userId).get(wallet.address), null);
  }
});

test("unassociated, malformed wallet and expired sessions cannot reach balance RPC", async () => {
  const config = readCanaryConfiguration(env())!;
  const rpc = { getGenesisHash: () => assert.fail("Unexpected RPC request") } as unknown as ReturnType<typeof createSolanaRpc>;
  const verify = async () => ({ userId: "did:privy:fixture", sessionId: "fixture", expiresAt: now / 1000 + 10 });
  const opts = { now: () => now, rpc, verify, associated: async () => new Map([[address(stock.mint), null]]) };
  const held = async () => assert.fail("Unexpected reservation observation");
  for (const patch of [{ associated: async () => new Map() },
    { verify: async () => null },
    { verify: async () => ({ ...await verify(), sessionId: "" }) },
    { verify: async () => ({ ...await verify(), expiresAt: now / 1000 }) }]) {
    const reader = createCanaryReader(config, held, { ...opts, ...patch });
    await assert.rejects(reader.balance("synthetic-session", stock.mint, stock), /wallet_not_associated|authentication_failed|session_expired/);
  }
  const reader = createCanaryReader(config, held, opts);
  await assert.rejects(reader.balance("synthetic-session", cash.usdcMint, stock), /wallet_not_associated/);
});

test("Devnet cannot satisfy Mainnet balance evidence and reservations preserve exact Sell Max", async () => {
  const config = readCanaryConfiguration(env())!;
  const rpc = { getGenesisHash: () => ({ send: async () => walletNetworks.devnet.genesis }),
    getMultipleAccounts: () => assert.fail("Wrong cluster must be rejected first") } as unknown as ReturnType<typeof createSolanaRpc>;
  const reader = createCanaryReader(config, async () => "0", { rpc,
    verify: async () => ({ userId: "did:privy:fixture", sessionId: "fixture", expiresAt: now / 1000 + 10 }),
    associated: async () => new Map([[address(stock.mint), null]]), now: () => now });
  await assert.rejects(reader.balance("synthetic-session", stock.mint, stock), /balance_network/);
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
  data.set(getAddressEncoder().encode(address(stock.mint)), 32);
  data.writeBigUInt64LE(BigInt(1001), 64);
  data[108] = 1;
  const binary = { data: [data.toString("base64"), "base64"], owner: cash.usdcProgram, executable: false };
  const token = { owner: cash.usdcProgram, executable: false, data: { program: "spl-token", parsed: {
    type: "account", info: { mint: String(cash.usdcMint), owner: address(stock.mint), state: "initialized", tokenAmount: { amount: "1001", decimals: 6 } },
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
    verify: async () => ({ userId: "did:privy:fixture", sessionId: "fixture", expiresAt: now / 1000 + 10 }),
    associated: async () => new Map([[address(stock.mint), null]]) });
  const result = await reader.balance("synthetic-session", stock.mint, stock);
  assert.equal(result.usdc.atoms, "1001");
  assert.equal(result.usdc.availableAtoms, "900");
  assert.equal(result.xstock.availableAtoms, "0");
  assert.equal(result.eligibleForExecution, false);
  token.data.parsed.info.mint = walletNetworks.devnet.usdcMint;
  await assert.rejects(reader.balance("synthetic-session", stock.mint, stock), /balance_accounts/);
});
