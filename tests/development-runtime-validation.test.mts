import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { verifiedCatalog } from "../lib/market-data/verified-catalog.mts";
import { parsePriceRows } from "../lib/market-data/jupiter/records.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { SOL_FEE_MINT } from "../lib/transactions/jupiter-economics.mts";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";
import { readMintAmountEvidence, readMintClock } from "../lib/xstocks/mint-amounts.mts";
import { attestDevelopmentMainnet, pinnedDevelopmentDatabase } from "../scripts/attest-development-mainnet.mts";
import { summarizePriceEvidence, validateDevelopmentJupiter } from "../scripts/validate-development-jupiter.mts";

const secret = "fixture-sensitive-text";
const rpcOrigin = "https://isolated.fixture.invalid";
const rpcUrl = new URL(`/${secret}`, rpcOrigin);
const rpcFingerprint = createHash("sha256").update(rpcUrl.href).digest("hex");
const role = "debro_development_market";
const dbUrl = (host: string, user = role) => `postgresql://${user}:${secret}@${host}/neondb?sslmode=require&channel_binding=require`;
const commit = "a".repeat(40);
const genuine = {
  VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview", VERCEL_GIT_PROVIDER: "github",
  VERCEL_GIT_REPO_OWNER: "franRappazzini", VERCEL_GIT_REPO_SLUG: "debro-app", VERCEL_GIT_COMMIT_REF: "development",
  VERCEL_GIT_COMMIT_SHA: commit, VERCEL_DEPLOYMENT_ID: "dpl_fixture", VERCEL_PROJECT_ID: "prj_fixture",
  DEBRO_ATTEST_EXPECTED_COMMIT: commit, DEBRO_ATTEST_EXPECTED_DEPLOYMENT_ID: "dpl_fixture",
  DEBRO_ATTEST_EXPECTED_PROJECT_ID: "prj_fixture", DEBRO_ATTEST_EXPECTED_WALLET_READS: "false",
  DEBRO_ATTEST_EXPECTED_PRIVY_APP_ID: "dev-app", DEBRO_ATTEST_EXPECTED_PRIVY_CLIENT_ID: "dev-client",
  NEXT_PUBLIC_PRIVY_APP_ID: "dev-app", NEXT_PUBLIC_PRIVY_CLIENT_ID: "dev-client",
  DEBRO_DEVELOPMENT_PRIVY_APP_ID: "dev-app", DEBRO_DEVELOPMENT_PRIVY_CLIENT_ID: "dev-client",
  DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: secret, DEBRO_ATTEST_EXPECTED_RPC_ORIGIN: rpcOrigin,
  DEBRO_DEVELOPMENT_RPC_ORIGIN: rpcOrigin, DEBRO_DEVELOPMENT_RPC_URL: rpcUrl.href,
  DEBRO_DEVELOPMENT_RPC_URL_SHA256: rpcFingerprint, DEBRO_ATTEST_EXPECTED_RPC_URL_SHA256: rpcFingerprint,
  DEBRO_DEV_EXPECTED_POOLED_HOST: "development-pooler.fixture.invalid", DEBRO_DEV_EXPECTED_DIRECT_HOST: "development.fixture.invalid",
  DATABASE_URL: dbUrl("development-pooler.fixture.invalid"), DATABASE_URL_UNPOOLED: dbUrl("development.fixture.invalid"),
};

test("private exact revision preflight refuses every mismatched binding before any probe", async () => {
  const checks = {
    database: async () => assert.fail("database probe"),
    rpcGenesis: async () => assert.fail("RPC probe"),
    privyApp: async () => assert.fail("Privy probe"),
  };
  const mismatches = [
    [{ VERCEL_GIT_COMMIT_REF: "gecko-mainnet" }, "wrong-deployment"],
    [{ VERCEL_GIT_COMMIT_SHA: "b".repeat(40) }, "wrong-deployment"],
    [{ VERCEL_DEPLOYMENT_ID: "dpl_stale" }, "wrong-deployment"],
    [{ VERCEL_TARGET_ENV: "other-preview" }, "wrong-deployment"],
    [{ VERCEL_GIT_REPO_OWNER: "fork" }, "wrong-deployment"],
    [{ DEBRO_ATTEST_EXPECTED_WALLET_READS: undefined }, "capability-mismatch"],
    [{ DEBRO_ATTEST_EXPECTED_WALLET_READS: "true" }, "capability-mismatch"],
    [{ DEBRO_DEVELOPMENT_TRADING_ENABLED: "true" }, "capability-mismatch"],
    [{ DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED: "true" }, "capability-mismatch"],
    [{ DEBRO_CANARY_DATABASE_URL: dbUrl("gecko.fixture.invalid") }, "capability-mismatch"],
    [{ DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: undefined }, "privy-configuration-mismatch"],
    [{ NEXT_PUBLIC_PRIVY_CLIENT_ID: "another-client" }, "privy-configuration-mismatch"],
    [{ DEBRO_DEVELOPMENT_RPC_URL: "https://another.fixture.invalid" }, "rpc-configuration-mismatch"],
    [{ DEBRO_DEVELOPMENT_RPC_URL: `${rpcOrigin}/another-account` }, "rpc-configuration-mismatch"],
    [{ DEBRO_ATTEST_EXPECTED_RPC_URL_SHA256: undefined }, "rpc-configuration-mismatch"],
    [{ NODE_TLS_REJECT_UNAUTHORIZED: "0" }, "rpc-configuration-mismatch"],
    [{ DATABASE_URL_UNPOOLED: dbUrl("gecko.fixture.invalid") }, "database-configuration-mismatch"],
    [{ DATABASE_URL: dbUrl("development-pooler.fixture.invalid", "neondb_owner") }, "database-configuration-mismatch"],
    [{ DATABASE_URL: `${genuine.DATABASE_URL}&sslmode=disable` }, "database-configuration-mismatch"],
    [{ DATABASE_URL: genuine.DATABASE_URL.replace("require", "prefer") }, "database-configuration-mismatch"],
  ] as const;
  for (const [changes, status] of mismatches) {
    assert.deepEqual(await attestDevelopmentMainnet({ ...genuine, ...changes }, checks), { status });
  }
});

test("attestation uses both TLS pins, verifies genesis and app, and reports only verdicts", async () => {
  const visited: string[] = [];
  const checks = {
    database: async (options: NonNullable<ReturnType<typeof pinnedDevelopmentDatabase>>) => {
      visited.push(options.host);
      assert.deepEqual(options.ssl, { rejectUnauthorized: true, servername: options.host });
      assert.equal(options.user, role);
      return "verified" as const;
    },
    rpcGenesis: async (url: URL) => {
      assert.equal(url.origin, rpcOrigin);
      return walletNetworks.mainnet.genesis;
    },
    privyApp: async (id: string, passedSecret: string) => {
      assert.equal(passedSecret, secret);
      return id;
    },
  };
  assert.deepEqual(await attestDevelopmentMainnet({ ...genuine, VERCEL_GIT_REPO_OWNER: "franrappazzini" }, checks), {
    status: "verified", pooled: "verified", direct: "verified", rpc: "verified", privy: "verified",
    walletReads: "disabled-as-expected",
  });
  assert.deepEqual(visited, [genuine.DEBRO_DEV_EXPECTED_POOLED_HOST, genuine.DEBRO_DEV_EXPECTED_DIRECT_HOST]);
  const failing = await attestDevelopmentMainnet(genuine, {
    database: async options => {
      if (options.host === genuine.DEBRO_DEV_EXPECTED_DIRECT_HOST) throw new Error(`TLS denied for ${secret}`);
      return "database-identity-mismatch";
    },
    rpcGenesis: async () => walletNetworks.devnet.genesis,
    privyApp: async () => "different-app",
  });
  assert.deepEqual(failing, { status: "failed", pooled: "database-identity-mismatch", direct: "database-unavailable",
    rpc: "mainnet-genesis-unverified", privy: "privy-app-unverified", walletReads: "disabled-as-expected" });
  assert.ok(!JSON.stringify(failing).includes(secret));
});

const expected = new Map<string, { decimals: number; tokenProgram: string }>([
  ...verifiedCatalog.map(asset => [asset.mint, asset] as const),
  [SOL_FEE_MINT, { decimals: 9, tokenProgram: tokenPrograms[0] }],
  [walletNetworks.mainnet.usdcMint, { decimals: 6, tokenProgram: tokenPrograms[0] }],
]);
const now = Date.parse("2026-12-16T18:00:00.000Z");
const priceRow = (decimals: number) => ({ usdPrice: 120.125, decimals, priceChange24h: null,
  blockId: 1234, createdAt: "2025-01-01T00:00:00.000Z", liquidity: 900 });

test("110-mint pass uses only five paced exact-mint reads and sanitizes partial coverage", async () => {
  const requests: { dataset: string; mints: string[]; time: number }[] = [];
  const invalid = verifiedCatalog[0].mint;
  const omitted = verifiedCatalog[1].mint;
  let time = now;
  const report = await validateDevelopmentJupiter({ key: secret, spacingMs: 2_000, expiresAt: now + 60_000,
    now: () => time, delay: async ms => { time += ms; },
    fetcher: async (input, init) => {
      assert.equal(init?.method, "GET");
      assert.equal(init.redirect, "error");
      assert.equal(new Headers(init.headers).get("x-api-key"), secret);
      const url = new URL(String(input));
      assert.equal(url.origin, "https://api.jup.ag");
      const price = url.pathname === "/price/v3";
      if (!price) assert.equal(url.pathname, "/tokens/v2/search");
      const mints = url.searchParams.get(price ? "ids" : "query")!.split(",");
      requests.push({ dataset: price ? "price" : "tokens", mints, time });
      time += 10;
      if (price) return Response.json(Object.fromEntries(mints.filter(mint => mint !== omitted).map(mint => [mint,
        { ...priceRow(expected.get(mint)!.decimals), ...(mint === invalid && { usdPrice: secret }) }])));
      return Response.json(mints.map(mint => ({ ...expected.get(mint)!, id: mint, name: secret })));
    },
  });
  assert.equal(report.status, "complete");
  assert.deepEqual(requests.map(({ mints }) => mints.length), [50, 50, 10, 100, 10]);
  for (const dataset of ["price", "tokens"]) {
    const mints = requests.filter(x => x.dataset === dataset).flatMap(x => x.mints);
    assert.equal(mints.length, expected.size);
    assert.deepEqual(new Set(mints), new Set(expected.keys()));
  }
  assert.deepEqual(requests.map(row => row.time - now), [0, 2010, 4020, 6030, 8040]);
  assert.deepEqual(report.references, { SOL: "observed", USDC: "observed" });
  assert.deepEqual(report.results[0].omitted, [omitted]);
  assert.deepEqual(report.results[0].invalid, [invalid]);
  assert.ok(report.prices.every(row => row.observedAt === null && row.priceBasis === "unverified"));
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.ok(!JSON.stringify(report).includes("120.125"));
});

test("read-only pass stops on denial, malformed envelope or 429 with conservative cooldown", async () => {
  for (const [status, verdict] of [[403, "provider-denied"], [401, "provider-denied"],
    [429, "rate-limited"], [200, "invalid-response"], [503, "provider-unavailable"]] as const) {
    let attempts = 0;
    const result = await validateDevelopmentJupiter({ key: secret, spacingMs: 2_000, expiresAt: now + 60_000,
      now: () => now, delay: async () => assert.fail("no further request"), fetcher: async () => {
        attempts++;
        return new Response(secret, { status, headers: status === 429 ? {
          "retry-after": "55", "x-ratelimit-reset": String(now / 1_000 + 61),
        } : {} });
      },
    });
    assert.equal(attempts, 1);
    assert.equal(result.status, verdict);
    if (result.status === "rate-limited") assert.equal(result.retryNotBefore, now + 61_000);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  const closed = await validateDevelopmentJupiter({ key: secret, spacingMs: 1_999, expiresAt: now + 60_000,
    now: () => now, fetcher: async () => assert.fail("no upstream traffic") });
  assert.deepEqual(closed, { status: "authorization-required", attempts: 0 });
  const cli = spawnSync(process.execPath, ["scripts/validate-development-jupiter.mts", "--live"], {
    encoding: "utf8", env: { NODE_ENV: "test", JUPITER_API_KEY: secret },
  });
  assert.equal(cli.status, 1);
  assert.deepEqual(JSON.parse(cli.stdout), { status: "authorization-required" });
  assert.equal(cli.stderr, "");
});

test("price recency and basis require separate matching evidence at a scheduled Token-2022 change", () => {
  const { mint, decimals, tokenProgram } = verifiedCatalog.find(asset => asset.tokenProgram === tokenPrograms[1])!;
  const identity = { mint, decimals, tokenProgram, cluster: "mainnet" } as const;
  const parsed = parsePriceRows(JSON.stringify({ [mint]: priceRow(decimals) }), new Map([[mint, identity]])).get(mint);
  assert.ok(parsed?.kind === "observed");
  const price = parsed.value;
  const scheduledAt = now + 10_000;
  function mintEvidence(time: number) {
    const clock = readMintClock({ owner: "Sysvar1111111111111111111111111111111111111", executable: false,
      data: { parsed: { type: "clock", info: { slot: 222, unixTimestamp: time / 1_000 } } } }, BigInt(222), time);
    return readMintAmountEvidence({ owner: tokenProgram, executable: false, data: { program: "spl-token-2022", space: 300, parsed: {
      type: "mint", info: { decimals, isInitialized: true, extensions: [{ extension: "scaledUiAmountConfig", state: {
        multiplier: 1.5, newMultiplier: 2.5, newMultiplierEffectiveTimestamp: scheduledAt / 1_000,
      } }] },
    } } }, identity, clock);
  }
  const quantity = mintEvidence(now);
  const observation = { blockId: 1234, observedAt: now - 1_000 };
  const basis = { identity, ...observation, validUntil: now + 20_000, kind: "scaled", multiplier: 1.5 } as const;
  assert.equal(summarizePriceEvidence(price, now, now, 15_000).recency, "unverified");
  assert.equal(summarizePriceEvidence(price, now, now, 15_000, { observation, quantity }).priceBasis, "unverified");
  assert.equal(summarizePriceEvidence(price, now, now, 15_000, { observation, quantity, basis }).priceBasis, "scaled");
  assert.equal(summarizePriceEvidence(price, now, now, 15_000,
    { observation, quantity, basis: { ...basis, kind: "raw" } }).priceBasis, "raw");
  assert.equal(summarizePriceEvidence(price, now, scheduledAt, 15_000, { observation, quantity, basis }).priceBasis, "unverified");
  assert.equal(summarizePriceEvidence(price, now, scheduledAt, 15_000,
    { observation, quantity: mintEvidence(scheduledAt), basis }).priceBasis, "unverified");
  assert.equal(summarizePriceEvidence(price, now, now + 20_000, 15_000, { observation, quantity, basis }).recency, "stale-at-evaluation");
});
