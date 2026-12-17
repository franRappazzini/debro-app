import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import postgres from "postgres";
import { createJupiterMarketAdapters } from "../lib/market-data/jupiter/adapter.mts";
import { createJupiterOptionalGet } from "../lib/market-data/jupiter-optional-get.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { developmentJupiterCoordinator, verifyDevelopmentMarketRole } from "../lib/transactions/jupiter-postgres-quota.mts";
import { developmentJupiterContext, verifyDevelopmentJupiterApproval } from "../lib/transactions/jupiter-preview-policy.mts";
import { createJupiterDiagnosticOrderGet, createJupiterQuoteTransport } from "../lib/transactions/jupiter-quote-transport.mts";
import { createJupiterCoordinator, localJupiterQuota } from "../lib/transactions/jupiter-request-coordinator.mts";
import { createXStockQuoteHandler } from "../lib/transactions/xstocks-quote.mts";

const epoch = 1_796_300_000_000;
const signal = new AbortController().signal;
const asset = verifiedAssets[0];
const usdc = walletNetworks.mainnet.usdcMint;
const order = { inputMint: usdc, outputMint: asset.mint, inputAtoms: "1000000" };
const priceUrl = new URL("https://api.jup.ag/price/v3");
priceUrl.searchParams.set("ids", asset.mint);

function fixture() {
  let time = epoch;
  const now = () => time;
  const advance = (ms: number) => { time += ms; };
  const store = localJupiterQuota(now);
  const first = createJupiterCoordinator(store, 30, 2000);
  const second = createJupiterCoordinator(store, 30, 2000);
  return { now, advance, store, first, second };
}

test("Development is paced across instances, holds one active lease, and prioritizes a waiting interactive request", async () => {
  const { now, advance, first, second } = fixture();
  assert.equal(await first.acquire("cold-price", true, signal), null);
  advance(2000);
  assert.deepEqual(await second.acquire("interactive", false, signal), { retryAt: now() + 250 });
  advance(1000);
  await first.release("cold-price", 200, new Headers(), now(), true);
  advance(1999);
  assert.ok(await second.acquire("interactive", false, signal));
  advance(1);
  assert.ok(await first.acquire("background-refresh", true, signal));
  assert.equal(await second.acquire("interactive", false, signal), null);
  await second.release("interactive", 200, new Headers(), now(), true);
  advance(-1000); // a backward clock adjustment cannot create a new slot
  assert.ok(await first.acquire("early", true, signal));
  advance(3000);
  assert.equal(await first.acquire("next", true, signal), null);
});

test("Development admits at most 30 starts per sliding minute and reserves the last six for interactive use", async () => {
  const { now, advance, store, first, second } = fixture();
  for (let i = 0; i < 30; i++) {
    if (i >= 24) assert.deepEqual(await first.acquire("extra-refresh", true, signal), { retryAt: epoch + (i - 23) * 2000 + 58_000 });
    const id = String(i);
    assert.equal(await second.acquire(id, i < 24, signal), null);
    await first.release(id, 200, new Headers(), now(), true);
    if (i < 29) advance(2000);
  }
  advance(1900);
  assert.deepEqual(await second.acquire("early", false, signal), { retryAt: epoch + 60_000 });
  assert.equal((await store(state => state.started)).length, 30);
  advance(100);
  assert.equal(await second.acquire("next-minute", false, signal), null);
  assert.equal((await store(state => state.started)).length, 30);
});

test("Development observes shared 429 cooldown and never establishes provider credit from missing headers", async () => {
  const { now, advance, store, first, second } = fixture();
  assert.equal(await first.acquire("limited", true, signal), null);
  await first.release("limited", 429, new Headers({
    "Retry-After": "8",
    "x-ratelimit-reset": String((epoch + 4000) / 1000),
  }), now() - 30_000, true);
  advance(7900);
  assert.deepEqual(await second.acquire("early", false, signal), { retryAt: epoch + 8000 });
  advance(100);
  assert.equal(await second.acquire("probe", false, signal), null);
  assert.ok(await first.acquire("concurrent", false, signal));
  await second.release("probe", 200, new Headers(), now(), true);
  assert.ok((await store(state => state.remaining))! <= 0);
  advance(2000);
  assert.equal(await first.acquire("no-credit-probe", false, signal), null);
  await first.release("no-credit-probe", 429, new Headers({ "Retry-After": "invalid" }), now(), true);
  assert.ok(await second.acquire("missing-header-cooldown", false, signal));
  advance(2000);
  assert.equal(await second.acquire("provider-cap-probe", false, signal), null);
  await second.release("provider-cap-probe", 200, new Headers({
    "x-ratelimit-current": "1", "x-ratelimit-remaining": "0",
  }), now(), true);
  advance(60_000);
  assert.ok(await first.acquire("below-reserve", true, signal));
  assert.equal(await second.acquire("interactive-only", false, signal), null);
});

test("a short provider cooldown preserves an interactive caller's first slot", async () => {
  const { now, advance, first, second } = fixture();
  assert.equal(await first.acquire("limited", true, signal), null);
  await first.release("limited", 429, new Headers({ "retry-after": "3" }), now(), true);
  advance(1_000);
  assert.deepEqual(await second.acquire("waiting-interactive", false, signal), { retryAt: epoch + 3000 });
  advance(2_000);
  assert.ok(await first.acquire("optional-recovery", true, signal));
  assert.equal(await second.acquire("waiting-interactive", false, signal), null);
});

test("a late 429 after orphan cleanup anchors relative delay to the database clock", async () => {
  const { now, advance, store, first, second } = fixture();
  assert.equal(await first.acquire("late", true, signal), null);
  advance(8_000);
  assert.equal(await second.acquire("recovery", false, signal), null);
  await second.release("recovery", 200, new Headers({ "x-ratelimit-remaining": "20" }), now(), true);
  advance(61_000);
  assert.equal(await second.acquire("cleanup", false, signal), null);
  await second.release("cleanup", 200, new Headers(), now(), true);
  assert.equal(await store(state => state.orphan?.late), undefined);

  await first.release("late", 429, new Headers({ "retry-after": "8" }), now() - 30_000, true);
  assert.equal(await store(state => state.blockedUntil), now() + 8_000);
  assert.deepEqual(await second.acquire("during-late-cooldown", false, signal), { retryAt: now() + 8_000 });
});

test("cancellation spends no slot before admission and abandoned leases recover conservatively", async () => {
  const { now, advance, store, first, second } = fixture();
  assert.ok(await first.acquire("cancelled", false, AbortSignal.abort()));
  assert.deepEqual(await store(state => state.started), []);
  assert.equal(await first.acquire("possibly-dispatched", true, signal), null);
  advance(7900);
  assert.deepEqual(await second.acquire("too-early", false, signal), { retryAt: epoch + 8000 });
  advance(100);
  assert.equal(await second.acquire("recovery", false, signal), null);
  await first.release("possibly-dispatched", 429, new Headers(), now(), true);
  assert.ok(await store(state => state.blockedUntil) >= now() + 1000);
  assert.ok(await second.acquire("requires-recovery-release", true, signal));
});

test("a cold or stale optional cache sheds work during pacing and a warm read adds no dispatch", async () => {
  const { now, advance, first, second } = fixture();
  let sends = 0;
  const load = (coordinator: typeof first) => {
    const get = createJupiterOptionalGet({
      coordinator, now,
      fetcher: async () => {
        sends++;
        return Response.json({ [asset.mint]: {
          usdPrice: 42, decimals: asset.decimals, priceChange24h: 0, blockId: 300,
          createdAt: "2026-01-01T00:00:00Z", liquidity: 400,
        } });
      },
    });
    return createJupiterMarketAdapters({ now, get: (url, request, parse) => get(url, {}, request, parse) });
  };
  const a = load(first), b = load(second);
  assert.equal((await a.price([asset.mint]))[0].status, "fresh");
  assert.equal((await b.price([asset.mint]))[0].status, "unavailable");
  advance(2000);
  assert.equal((await a.price([asset.mint]))[0].status, "fresh");
  assert.equal(sends, 1);
  assert.equal((await b.price([asset.mint]))[0].status, "fresh");
  assert.equal(sends, 2);
  advance(60_000);
  assert.equal(await first.acquire("interactive", false, signal), null);
  const result = (await a.price([asset.mint]))[0];
  assert.equal(result.status, "stale");
  assert.equal(sends, 2);
});

test("real Jupiter fetch requires trusted deployment metadata even when a key is configured", async t => {
  const fetchSpy = t.mock.method(globalThis, "fetch", async () => Response.json({ fixture: true }));
  const hostedCanary = {
    VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview", VERCEL_URL: "canary.fixture.invalid",
    VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "franRappazzini", VERCEL_GIT_REPO_SLUG: "debro-app",
    VERCEL_GIT_COMMIT_REF: "gecko-mainnet", DEBRO_ENVIRONMENT: "gecko-mainnet", DEBRO_CANARY_NETWORK: "mainnet",
    NEXT_PUBLIC_DEBRO_CANARY: "true", JUPITER_API_KEY: "offline-fixture",
    DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED: "true", DEBRO_DEVELOPMENT_TRADING_ENABLED: "true",
  };
  function setEnv(vars: Record<string, string | undefined>) {
    for (const [key, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const original = Object.fromEntries(Object.keys(hostedCanary).map(key => [key, process.env[key]]));
  t.after(() => setEnv(original));
  const handler = createXStockQuoteHandler({
    verify: async () => ({ userId: "fixture", sessionId: "fixture", expiresAt: Math.floor(Date.now() / 1000) + 60 }),
  });
  const request = new Request(`https://fixture.invalid/api/trading/quote?assetId=${asset.assetId}&direction=buy&inputAtoms=1000000`);
  const fallback = createJupiterQuoteTransport();
  const build = createJupiterDiagnosticOrderGet(usdc);
  const { first, store } = fixture();
  const get = createJupiterOptionalGet({ coordinator: first });
  const explicitFetchGet = createJupiterOptionalGet({ fetcher: globalThis.fetch, coordinator: first });
  const explicitFetchOrder = createJupiterQuoteTransport({ fetcher: globalThis.fetch, coordinator: first });
  for (const change of [
    { VERCEL_GIT_COMMIT_REF: "development" }, { VERCEL_GIT_COMMIT_REF: undefined },
    { VERCEL_GIT_COMMIT_REF: "feature" }, { VERCEL_GIT_REPO_OWNER: "untrusted-owner" },
    { VERCEL_GIT_REPO_OWNER: undefined }, { VERCEL_ENV: undefined }, { VERCEL_ENV: "production" },
    { VERCEL_TARGET_ENV: "untrusted-preview" }, { NEXT_PUBLIC_DEBRO_CANARY: "false" },
    { VERCEL: undefined, VERCEL_ENV: undefined, VERCEL_TARGET_ENV: undefined, VERCEL_URL: undefined,
      VERCEL_GIT_PROVIDER: undefined, VERCEL_GIT_REPO_OWNER: undefined, VERCEL_GIT_REPO_SLUG: undefined,
      VERCEL_GIT_COMMIT_REF: undefined, DEBRO_ENVIRONMENT: undefined, DEBRO_CANARY_NETWORK: undefined,
      NEXT_PUBLIC_DEBRO_CANARY: undefined },
  ]) {
    setEnv({ ...hostedCanary, ...change });
    const response = await handler(request);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "quote_service_unavailable" });
    assert.equal((await fallback(order)).kind, "coordination-failure");
    assert.equal((await explicitFetchOrder(order)).kind, "coordination-failure");
    assert.equal((await build(order, true, undefined, { build: true })).kind, "coordination-failure");
    assert.deepEqual(await get(priceUrl, {}, signal, payload => payload.json()), { kind: "unavailable", reason: "coordination" });
    assert.deepEqual(await explicitFetchGet(priceUrl, {}, signal, payload => payload.json()), { kind: "unavailable", reason: "coordination" });
  }
  assert.deepEqual(await store(state => state.started), []);
  assert.equal(fetchSpy.mock.callCount(), 0);

  setEnv(hostedCanary);
  assert.equal((await fallback(order)).kind, "response");
  setEnv({ VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" });
  assert.equal((await fallback(order)).kind, "response");
  assert.equal(fetchSpy.mock.callCount(), 2);
});

test("Development requires a signed, scoped and unexpired approval for the exact deployment", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const fingerprint = "f".repeat(64);
  const grant = {
    purpose: "debro-development-jupiter-allocation/v1",
    projectId: "prj_fixture", deploymentId: "dpl_fixture", revision: "a".repeat(40), pooledHost: "pool.invalid",
    issuedAt: epoch - 1, expiresAt: epoch + 60_000, evidence: "attested-retirement-and-drain", market: true,
    keyFingerprint: fingerprint,
  };
  const env = {
    VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview",
    VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "franRappazzini", VERCEL_GIT_REPO_SLUG: "debro-app",
    VERCEL_GIT_COMMIT_REF: "development", VERCEL_GIT_COMMIT_SHA: grant.revision, VERCEL_DEPLOYMENT_ID: grant.deploymentId,
    VERCEL_PROJECT_ID: grant.projectId, DEBRO_DEV_EXPECTED_POOLED_HOST: grant.pooledHost,
    DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: "true", DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED: "true",
    DEBRO_DEVELOPMENT_TRADING_ENABLED: "true", JUPITER_API_KEY: "offline-fixture",
    DEBRO_DEVELOPMENT_JUPITER_OWNER_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
  };
  const signGrant = (document: typeof grant) => {
    const payload = Buffer.from(JSON.stringify(document));
    return { payload: payload.toString("base64url"), signature: sign(null, payload, privateKey).toString("base64url") };
  };
  const approval = signGrant(grant);
  const context = developmentJupiterContext(env, "market")!;
  const marketOnly = { ...env, DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: "false", DEBRO_DEVELOPMENT_TRADING_ENABLED: "false" };
  assert.deepEqual(developmentJupiterContext(marketOnly, "market"), context);
  assert.equal(developmentJupiterContext(marketOnly, "trading"), null);
  assert.equal(developmentJupiterContext({ ...marketOnly, DEBRO_DEVELOPMENT_TRADING_ENABLED: "true" }, "trading"), null);
  assert.deepEqual(verifyDevelopmentJupiterApproval(context, approval, fingerprint, epoch), {
    expiresAt: grant.expiresAt, market: true, trading: false, referenceCosts: false,
  });
  assert.equal(verifyDevelopmentJupiterApproval(context, approval, fingerprint, grant.expiresAt), null);
  assert.equal(verifyDevelopmentJupiterApproval(context, approval, "other-key", epoch), null);
  assert.equal(verifyDevelopmentJupiterApproval(context, null, fingerprint, epoch), null);
  assert.equal(verifyDevelopmentJupiterApproval(context, signGrant({ ...grant, evidence: "exclusive-validation-window" }), fingerprint, epoch), null);
  assert.equal(verifyDevelopmentJupiterApproval(context, { ...approval, payload: signGrant({ ...grant, market: false }).payload }, fingerprint, epoch), null);
  for (const wrong of [
    { projectId: "prj_other" }, { deploymentId: "dpl_other" }, { revision: "b".repeat(40) }, { pooledHost: "other.invalid" },
  ]) assert.equal(verifyDevelopmentJupiterApproval({ ...context, ...wrong }, approval, fingerprint, epoch), null);
  for (const invalid of [
    { VERCEL_GIT_REPO_OWNER: "untrusted" }, { VERCEL_GIT_COMMIT_REF: "feature" }, { VERCEL_TARGET_ENV: "production" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" }, { DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED: "false" },
    { DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: "invalid" }, { DEBRO_DEVELOPMENT_JUPITER_OWNER_PUBLIC_KEY: undefined },
    { DEBRO_CANARY_APP_SECRET: "synthetic" },
  ]) assert.equal(developmentJupiterContext({ ...env, ...invalid }, "market"), null);
});

const socket = process.env.DEBRO_TEST_POSTGRES_SOCKET;
test("two restricted PostgreSQL sessions serialize Development admission and share post-release pacing and cooldown", {
  skip: socket ? false : "Run bash scripts/check-transaction-postgres.sh tests/development-jupiter-admission.test.mts",
}, async t => {
  assert.match(socket!, /^\/tmp\/debro-tx-pg\.[a-zA-Z0-9]{8}$/u);
  const connect = (user: string, database = "neondb") => postgres({
    host: socket, port: 5432, database, user,
    password: "", ssl: false, max: 1, onnotice() {},
  });
  const runner = connect("debro_fixture", "debro_execution_fixture");
  t.after(() => runner.end());
  await runner`CREATE DATABASE neondb`;
  const admin = connect("debro_fixture");
  const sessions = [connect("debro_development_market"), connect("debro_development_market")];
  t.after(async () => { await Promise.all([admin, ...sessions].map(sql => sql.end())); });
  await admin`CREATE SCHEMA debro_transactions`;
  await admin.unsafe(await readFile(new URL("../db/migrations/0007_jupiter_main_quota.sql", import.meta.url), "utf8"));
  await admin`CREATE ROLE debro_development_market LOGIN NOINHERIT`;
  await admin`REVOKE TEMPORARY ON DATABASE neondb FROM PUBLIC`;
  await admin`GRANT USAGE ON SCHEMA debro_transactions TO debro_development_market`;
  await admin`GRANT SELECT (scope, state), INSERT (scope, state), UPDATE (state)
    ON debro_transactions.jupiter_main_quota TO debro_development_market`;

  assert.equal(await verifyDevelopmentMarketRole(admin), false);
  assert.equal(await verifyDevelopmentMarketRole(sessions[0]), true);
  await admin`CREATE TABLE debro_transactions.intents (id text)`;
  assert.equal(await verifyDevelopmentMarketRole(sessions[0]), true);
  await admin`GRANT SELECT (id) ON debro_transactions.intents TO debro_development_market`;
  assert.equal(await verifyDevelopmentMarketRole(sessions[0]), false);
  await admin`REVOKE SELECT (id) ON debro_transactions.intents FROM debro_development_market`;
  await admin`GRANT UPDATE (scope) ON debro_transactions.jupiter_main_quota TO debro_development_market`;
  assert.equal(await verifyDevelopmentMarketRole(sessions[1]), false);
  await admin`REVOKE UPDATE (scope) ON debro_transactions.jupiter_main_quota FROM debro_development_market`;
  await admin`CREATE FUNCTION debro_transactions.fixture_definer() RETURNS integer
    LANGUAGE SQL SECURITY DEFINER RETURN 1`;
  assert.equal(await verifyDevelopmentMarketRole(sessions[1]), false);
  await admin`REVOKE EXECUTE ON FUNCTION debro_transactions.fixture_definer() FROM PUBLIC`;
  assert.equal(await verifyDevelopmentMarketRole(sessions[1]), true);

  const [first, second] = sessions.map(developmentJupiterCoordinator);
  const race = await Promise.all([first.acquire("one", true, signal), second.acquire("two", true, signal)]);
  assert.equal(race.filter(lease => lease === null).length, 1);
  const owner = race[0] === null ? "one" : "two";
  await second.release(owner, 200, new Headers(), Date.now(), true);
  const [persisted] = await admin<{ pacedUntil: number }[]>`SELECT (state ->> 'pacedUntil')::float8 AS "pacedUntil"
    FROM debro_transactions.jupiter_main_quota WHERE scope = 'development:main'`;
  const deferred = await first.acquire("before-spacing", true, signal);
  assert.deepEqual(deferred, { retryAt: persisted.pacedUntil });
  await pause(Math.max(0, deferred!.retryAt - Date.now()) + 25);
  assert.equal(await second.acquire("after-spacing", false, signal), null);
  await second.release("after-spacing", 429, new Headers({ "retry-after": "10" }), Date.now(), true);
  const cooldown = await first.acquire("during-cooldown", false, signal);
  assert.ok(cooldown && cooldown.retryAt >= persisted.pacedUntil + 10_000);
});
