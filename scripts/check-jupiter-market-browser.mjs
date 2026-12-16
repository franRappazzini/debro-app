import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { constants, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { preparePortfolioTradeFixture, checkPortfolioTrade } from "./market-fixtures/portfolio-trade.mjs";
import { prepareDevelopmentReadsFixture, checkDevelopmentReads } from "./market-fixtures/development-reads.mjs";

const portfolioTrade = process.argv.includes("--portfolio-trade");
const developmentReads = process.argv.includes("--development-reads");
assert.ok(!(portfolioTrade && developmentReads), "Select one fixture flow at a time");
const [playwrightModule, chromePath] = process.argv.slice(2).filter(argument => !["--portfolio-trade", "--development-reads"].includes(argument));
assert.ok(playwrightModule, "Supply an absolute path to an installed Playwright module and optionally Chrome");
const { chromium } = await import(playwrightModule);
const root = fileURLToPath(new URL("..", import.meta.url));
const fixture = mkdtempSync(join(tmpdir(), "debro-market-browser-"));
const next = join(fixture, "node_modules/next/dist/bin/next");
const state = join(fixture, "fixture-state.json");
const log = join(fixture, "fixture-log.txt");
const appId = "coffline00000000000000000";
const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const publicJwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "offline", alg: "ES256", use: "sig" };
const env = {
  PATH: process.env.PATH,
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_PRIVY_APP_ID: appId,
  PRIVY_APP_SECRET: "synthetic-not-a-secret",
  DEBRO_OFFLINE_PUBLIC_JWK: JSON.stringify(publicJwk),
  COINGECKO_API_KEY: "fixture-only",
  FIXTURE_LOG: log,
  FIXTURE_STATE: state,
};
const writeState = (mode, offset) => writeFileSync(state, JSON.stringify({ mode, offset }));
const readLog = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
const port = Number(process.env.DEBRO_FIXTURE_PORT ?? 3197);
const origin = `http://127.0.0.1:${port}`;
const marketPath = "/api/assets/market-data";
let server;
let browser;
try {
  for (const name of ["app", "components", "lib", "public", "scripts", "node_modules", "proxy.ts",
    "next.config.ts", "package.json", "package-lock.json", "tsconfig.json"]) {
    cpSync(realpathSync(join(root, name)), join(fixture, name), {
      recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true,
    });
  }
  const sdkFixture = join(fixture, "scripts/auth-fixtures/offline-privy-client.mjs");
  writeFileSync(sdkFixture, readFileSync(sdkFixture, "utf8")
    .replace('id: "did:privy:offline"', 'id: "did:privy:offline-a"')
    .replace('async () => "offline-fixture"', 'async () => sessionStorage.getItem("debro-market-test-token")'));
  const config = join(fixture, "next.config.ts");
  writeFileSync(config, readFileSync(config, "utf8").replace("turbopack: {", `turbopack: {
    resolveAlias: {
      "@privy-io/react-auth": "./scripts/auth-fixtures/offline-privy-client.mjs",
      "@privy-io/react-auth/solana": "./scripts/auth-fixtures/offline-privy-client.mjs",
    },`));
  if (!developmentReads) writeFileSync(join(fixture, "lib/market-data/web-server.ts"), `
import "server-only";
import { readFileSync } from "node:fs";
import { createJupiterCoordinator, initialJupiterQuota } from "../transactions/jupiter-request-coordinator.mts";
import { createJupiterOptionalGet } from "./jupiter-optional-get.mts";
import { createJupiterMarketAdapters } from "./jupiter/adapter.mts";
import { createJupiterWebMarket } from "./jupiter/web-market.mts";
import { selectWebMarketReader } from "./web-provider.mts";
import { getMarketData } from "./server";

const fixtureState = () => JSON.parse(readFileSync(process.env.FIXTURE_STATE!, "utf8"));
const now = () => Date.now() + fixtureState().offset;
const state = initialJupiterQuota();
const coordinator = createJupiterCoordinator(async change => change(state, now()), 30);
// This build runs only with its local upstream interception preload.
const get = createJupiterOptionalGet({ coordinator, fetcher: (...args) => fetch(...args), now, jitter: () => 0 });
export const fixtureAdapters = createJupiterMarketAdapters({
  now, get: (url, signal, parse) => get(url, { "x-api-key": "fixture-only" }, signal, parse),
});
const candidate = selectWebMarketReader(getMarketData, { provider: "jupiter", read: createJupiterWebMarket(fixtureAdapters, now) });
const rollback = selectWebMarketReader(getMarketData);
export const getWebMarketData: typeof candidate = (ids, options) =>
  (fixtureState().mode === "rollback" ? rollback : candidate)(ids, options);
`);
  const wallets = portfolioTrade ? await preparePortfolioTradeFixture({ root, fixture, env }) : undefined;
  const readsFixture = developmentReads ? await prepareDevelopmentReadsFixture({ root, fixture, env }) : undefined;
  const preload = readsFixture?.preload ?? join(fixture, "scripts/market-fixtures/upstream.mjs");
  writeState("ok", 0);
  writeFileSync(log, "");
  assert.equal(spawnSync(process.execPath, ["--import", preload, next, "build"], {
    cwd: fixture, env, stdio: "inherit",
  }).status, 0);
  server = spawn(process.execPath, ["--import", preload, next, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: fixture, env, stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    if ((await fetch(origin + "/api/auth/session").catch(() => null))?.status === 401) break;
    assert.equal(server.exitCode, null);
    assert.ok(i < 99, "Fixture server did not start");
    await pause(100);
  }

  const now = Math.floor(Date.now() / 1000);
  const signedToken = audience => {
    const input = `${encode({ alg: "ES256", typ: "JWT", kid: "offline" })}.${encode({
      aud: audience, iss: "privy.io", sub: "did:privy:offline-a", sid: "offline-a", iat: now, exp: now + 600,
    })}`;
    return `${input}.${sign("sha256", Buffer.from(input), { key: keys.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  };
  const value = signedToken(appId);
  browser = await chromium.launch({ executablePath: chromePath, args: ["--disable-background-networking"] });
  async function openContext(width) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    await context.addCookies([{ name: "privy-token", value, url: origin, httpOnly: true }]);
    await context.addInitScript(token => sessionStorage.setItem("debro-market-test-token", token), value);
    await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    return { context, page };
  }
  if (wallets) await checkPortfolioTrade({ browser, origin, token: value, wallets, readLog });
  else if (readsFixture) await checkDevelopmentReads({ browser, origin, token: value, wrongAppToken: signedToken("offline-other-app"),
    wallets: readsFixture.wallets, readLog });
  else await checkMarket(openContext, value);
} finally {
  await browser?.close();
  if (server?.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise(resolve => server.once("exit", resolve));
  }
  rmSync(fixture, { recursive: true, force: true });
}

async function checkMarket(openContext, value) {
  const results = [];
  for (const width of [1440, 390, 320]) {
    const { context, page } = await openContext(width);
    const requests = [];
    page.on("request", request => {
      if (request.url().startsWith(origin + marketPath)) requests.push(new URL(request.url()).search);
    });
    const offset = readLog().length;
    await page.goto(origin);
    await page.getByText("$127.13", { exact: true }).first().waitFor();
    await page.locator(".home-market a[href='/discover']").click();
    await page.waitForURL("**/discover");
    const search = page.locator("#discover-search");
    await search.fill("AAPLx");
    await page.locator("main").getByText("AAPLx", { exact: true }).filter({ visible: true }).first().waitFor();
    // Unknown classifications are available in All and excluded by the stock filter.
    const stocks = page.getByText("Stocks", { exact: true }).first();
    if (await stocks.isVisible()) {
      await stocks.click();
      await page.waitForFunction(() => new URLSearchParams(location.search).get("category") === "stock");
      await page.getByText("All assets", { exact: true }).first().click();
    }
    await page.locator("main").getByText("AAPLx", { exact: true }).filter({ visible: true }).first().click();
    await page.waitForURL("**/assets/aaplx?network=mainnet");
    await page.getByRole("heading", { name: /Apple/ }).first().waitFor();
    await page.getByText("$127.13", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Back" }).click();
    await page.waitForURL("**/discover*");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    assert.equal(overflow, false, `document overflow at ${width}px`);
    assert.deepEqual(requests, ["?history=0"]);
    const report = { width, browserRequests: requests.length, upstream: readLog().slice(offset).sort() };
    results.push(report);
    console.log(JSON.stringify(report));
    await context.close();
  }
  assert.deepEqual(results[0].upstream, ["price:10:ok", "price:50:ok", "price:50:ok", "tokens:100:ok", "tokens:8:ok"]);
  for (const width of results.slice(1)) assert.deepEqual(width.upstream, []);

  // Start on detail with no catalog observer and advance only the browser clock.
  // The first minute should wake the same catalog refresh owner.
  const direct = await openContext(390);
  const directQueries = [];
  direct.page.on("request", request => {
    if (request.url().startsWith(origin + marketPath)) directQueries.push(new URL(request.url()).search);
  });
  const beforeDirect = readLog().length;
  await direct.page.clock.install();
  await direct.page.goto(origin + "/assets/aaplx?network=mainnet");
  await direct.page.getByText("$127.13", { exact: true }).first().waitFor();
  assert.deepEqual(directQueries, ["?asset=aaplx&history=0"]);
  const refreshed = direct.page.waitForResponse(response => response.url() === origin + marketPath + "?history=0");
  await direct.page.clock.runFor(61_000);
  assert.equal((await refreshed).status(), 200);
  assert.deepEqual(directQueries, ["?asset=aaplx&history=0", "?history=0"]);
  await direct.context.close();
  assert.equal(readLog().length, beforeDirect);

  const read = async (id, web = true) => {
    const response = await fetch(origin + marketPath + "?asset=" + id, { headers: {
      Cookie: `privy-token=${value}`, ...(web ? { "x-debro-market-consumer": "web" } : {}),
    } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    return (await response.json()).assets[0];
  };
  const missing = await read("abbvx");
  assert.equal(missing.availability, "unavailable");
  assert.equal(missing.indicativePriceUsd, null);
  const apple = await read("aaplx");
  assert.equal(apple.indicativePriceUsd, "127.125");
  assert.equal(apple.change24hPercent, "0");
  assert.equal(apple.volume24hUsd, null);
  assert.equal(apple.sparkline7d, null);
  assert.equal(apple.returns, null);
  assert.equal(apple.providerTimestamp, null);
  assert.equal(apple.eligibleForValuation, false);

  writeState("429", 61_000);
  const first429 = readLog().length;
  const stale = await read("aaplx");
  assert.equal(stale.priceFreshness, "stale");
  assert.equal(stale.indicativePriceUsd, apple.indicativePriceUsd);
  await read("aaplx");
  assert.deepEqual(readLog().slice(first429), ["price:1:429"]);
  writeState("error", 901_000);
  const firstError = readLog().length;
  const expired = await read("aaplx");
  assert.equal(expired.priceFreshness, "unavailable");
  assert.equal(expired.indicativePriceUsd, null);
  const errorAttempts = readLog().slice(firstError);
  // The first post-cooldown admission probes for capacity. A failing probe
  // cannot authorize an immediate second upstream dispatch.
  assert.deepEqual(errorAttempts, ["price:1:error"]);

  const beforeDefault = readLog().length;
  const defaultAsset = await read("aaplx", false);
  assert.equal(defaultAsset.provider, undefined);
  assert.equal(defaultAsset.indicativePriceUsd, "83");
  assert.equal(defaultAsset.returns.change7dPercent, "9");
  assert.deepEqual(readLog().slice(beforeDefault), ["coingecko", "coingecko"]);
  writeState("rollback", 901_000);
  const beforeRollback = readLog().length;
  const restored = await read("spyx");
  assert.equal(restored.provider, undefined);
  assert.equal(restored.indicativePriceUsd, "83");
  assert.deepEqual(readLog().slice(beforeRollback), ["coingecko", "coingecko"]);
  console.log(JSON.stringify({
    results, directQueries, throttledAttempts: 1, errorAttempts, sharedDefaultRequests: 2, rollbackRequests: 2,
  }, null, 2));
}
