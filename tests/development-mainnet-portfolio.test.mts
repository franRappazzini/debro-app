import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { readDevelopmentMainnetConfiguration, readDevelopmentPrivyConfiguration } from "../lib/portfolio/development-mainnet.mts";
import { createDevelopmentPortfolioHandler, createDevelopmentReadRpc } from "../lib/portfolio/development-portfolio.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { readCanaryConfiguration } from "../lib/transactions/mainnet-canary.mts";
import { createPortfolioFixtureRpc, portfolioFixtureWallets } from "./fixtures/jupiter-portfolio.mts";

const env = {
  VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview", VERCEL_GIT_COMMIT_REF: "development",
  VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "franRappazzini", VERCEL_GIT_REPO_SLUG: "debro-app",
  DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: "true", NEXT_PUBLIC_PRIVY_APP_ID: "development-app",
  NEXT_PUBLIC_PRIVY_CLIENT_ID: "development-client", DEBRO_DEVELOPMENT_PRIVY_APP_ID: "development-app",
  DEBRO_DEVELOPMENT_PRIVY_CLIENT_ID: "development-client", DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: "fixture",
  DEBRO_DEVELOPMENT_RPC_URL: "https://dev.rpc.invalid/mainnet", DEBRO_DEVELOPMENT_RPC_ORIGIN: "https://dev.rpc.invalid",
  DEBRO_DEVELOPMENT_RPC_URL_SHA256: createHash("sha256").update("https://dev.rpc.invalid/mainnet").digest("hex"),
};

test("Development uses the isolated profile only on the exact Preview ref with matching pins", () => {
  const config = readDevelopmentMainnetConfiguration(env);
  assert.equal(config.status, "ready");
  assert.equal(config.status === "ready" && config.network, "mainnet");
  assert.equal(readCanaryConfiguration(env), null);
  assert.equal(readDevelopmentMainnetConfiguration({ ...env, DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: undefined }).status, "off");
  for (const flag of ["DEBRO_DEVELOPMENT_TRADING_ENABLED", "DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED"]) {
    assert.equal(readDevelopmentMainnetConfiguration({ ...env, [flag]: "true" }).status, "ready");
  }
  assert.equal(readDevelopmentMainnetConfiguration({ ...env, DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: "false",
    DEBRO_DEVELOPMENT_TRADING_ENABLED: "true" }).status, "invalid");
  for (const override of [
    { VERCEL: undefined }, { VERCEL_ENV: "production" }, { VERCEL_TARGET_ENV: "custom" },
    { VERCEL_GIT_COMMIT_REF: "gecko-mainnet" }, { VERCEL_GIT_COMMIT_REF: "fork/development" },
    { VERCEL_GIT_REPO_OWNER: "fork-owner" }, { VERCEL_GIT_REPO_SLUG: undefined }, { VERCEL_GIT_PROVIDER: "gitlab" },
    { DEBRO_DEVELOPMENT_RPC_URL: "http://dev.rpc.invalid/mainnet" }, { DEBRO_DEVELOPMENT_RPC_ORIGIN: "https://canary.rpc.invalid" },
    { DEBRO_DEVELOPMENT_RPC_URL: "https://dev.rpc.invalid/other-credential-same-origin" },
    { DEBRO_DEVELOPMENT_RPC_URL: "https://api.mainnet-beta.solana.com", DEBRO_DEVELOPMENT_RPC_ORIGIN: "https://api.mainnet-beta.solana.com" },
    { NEXT_PUBLIC_PRIVY_APP_ID: "canary-app" }, { NEXT_PUBLIC_PRIVY_CLIENT_ID: "canary-client" },
    { DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: undefined }, { DEBRO_CANARY_PRIVY_APP_ID: "development-app" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    { NEXT_PUBLIC_DEBRO_CANARY: "true" }, { DEBRO_DEVELOPMENT_TRADING_ENABLED: "on" },
    { DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED: "on" },
  ]) assert.equal(readDevelopmentMainnetConfiguration({ ...env, ...override }).status, "invalid");
});

test("market-only Development uses its dedicated Privy identity while leaving Mainnet wallet reads off", () => {
  const market = { ...env, DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: "false", DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED: "true" };
  assert.equal(readDevelopmentMainnetConfiguration(market).status, "off");
  assert.equal(readDevelopmentPrivyConfiguration(market).status, "ready");
  assert.equal(readDevelopmentPrivyConfiguration({ ...market, DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: undefined }).status, "invalid");
  assert.equal(readDevelopmentPrivyConfiguration({ ...market, VERCEL_GIT_COMMIT_REF: "gecko-mainnet" }).status, "invalid");
});

test("read transport preserves wire atoms and rejects non-read methods before fetch", async () => {
  const requests: RequestInit[] = [];
  const rpc = createDevelopmentReadRpc(env.DEBRO_DEVELOPMENT_RPC_URL, async (url, request) => {
    assert.equal(url, env.DEBRO_DEVELOPMENT_RPC_URL);
    requests.push(request!);
    const { id, method } = JSON.parse(String(request?.body));
    assert.equal(method, "getBalance");
    return new Response(`{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":{"context":{"slot":120},"value":9007199254740993}}`);
  });
  const result = await rpc.getBalance(portfolioFixtureWallets[0] as Parameters<typeof rpc.getBalance>[0]).send();
  assert.equal(result.value, BigInt("9007199254740993"));
  assert.equal(requests[0].redirect, "error");
  await assert.rejects(rpc.getSlot().send(), /unsupported-development-rpc-method/u);
  assert.equal(requests.length, 1);
});

test("authenticated reads bind one wallet and fail closed on association, expiry or genesis changes", async () => {
  const config = readDevelopmentMainnetConfiguration(env);
  assert.ok(config.status === "ready");
  const [a, b] = portfolioFixtureWallets;
  let now = 1_000;
  let associated = [a, b];
  const fixture = createPortfolioFixtureRpc();
  const handle = createDevelopmentPortfolioHandler(config, { rpc: fixture.rpc, now: () => now,
    verify: async token => token === "dev-session" ? { userId: "dev-user", sessionId: "dev-session", expiresAt: 60 } : null,
    resolve: async user => { assert.equal(user, "dev-user"); return associated; },
  });
  const read = (query = "", cookie = "dev-session", authorization?: string) => handle(new Request(`https://preview.invalid/api/portfolio${query}`,
    { headers: authorization === undefined ? {} : { authorization } }), cookie);
  assert.equal((await read(`?wallet=${a}`, "other-app")).status, 401);
  assert.equal((await read(`?wallet=${a}`, "dev-session", "Bearer revoked")).status, 401);
  assert.equal((await read(`?wallet=${a}&wallet=${b}`)).status, 400);
  assert.equal((await read(`?wallet=${a}&minSlot=120`)).status, 400);
  assert.deepEqual((await (await read()).json()).positions, []);
  assert.equal(fixture.calls.length, 0);
  const first = await read(`?wallet=${a}`);
  assert.equal(first.status, 200);
  assert.match(first.headers.get("cache-control")!, /no-store/u);
  const firstBody = await first.json();
  assert.equal(firstBody.cluster, "mainnet");
  assert.equal(firstBody.solLamports, "9007199254740993");
  assert.equal(firstBody.usdcAvailableAtoms, "1234567");
  assert.equal(firstBody.positions.find((row: { asset: { id: string } }) => row.asset.id === "aaplx").rawAmount, "150000000");
  assert.deepEqual(firstBody.walletBalances.map((row: { address: string }) => row.address), [a]);
  const switched = await (await read(`?wallet=${b}`)).json();
  assert.equal(switched.solLamports, "24");
  assert.deepEqual(switched.walletBalances.map((row: { address: string }) => row.address), [b]);
  associated = [b];
  const before = fixture.calls.length;
  assert.equal((await read(`?wallet=${a}`)).status, 503);
  assert.equal(fixture.calls.length, before);
  fixture.state.genesis = walletNetworks.devnet.genesis;
  const wrongNetwork = await (await read(`?wallet=${b}`)).json();
  assert.equal(wrongNetwork.fundsStatus, "unavailable");
  assert.deepEqual(fixture.calls.slice(before).map(call => call.method), ["getGenesisHash"]);
  now = 60_000;
  assert.equal((await read(`?wallet=${b}`)).status, 401);
  assert.equal(fixture.calls.length, before + 1);
});
