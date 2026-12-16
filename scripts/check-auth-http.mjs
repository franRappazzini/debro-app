import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, writeFileSync, unlinkSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

// Build with synthetic env so this test never handles the Owner's credentials.
const appId = "coffline00000000000000000";
const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicJwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "offline", alg: "ES256", use: "sig" };
const env = {
  ...process.env,
  NEXT_PUBLIC_PRIVY_APP_ID: appId,
  NEXT_PUBLIC_PRIVY_CLIENT_ID: "",
  PRIVY_APP_SECRET: "synthetic-not-a-secret",
  XSTOCKS_ENVIRONMENT: "stage",
  COINGECKO_API_KEY: "",
  JUPITER_API_KEY: "",
  DEBRO_OFFLINE_PUBLIC_JWK: JSON.stringify(publicJwk),
  NEXT_TELEMETRY_DISABLED: "1",
};
const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
const preload = fileURLToPath(new URL("./auth-fixtures/offline-jwks.mjs", import.meta.url));

async function build() {
  const process = spawn(globalThis.process.execPath, [next, "build"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  process.stdout.on("data", value => { output += value; });
  process.stderr.on("data", value => { output += value; });
  const code = await new Promise(resolve => process.on("exit", resolve));
  assert.equal(code, 0, `Synthetic build failed: ${output}`);
}
if (!process.argv.includes("--skip-build")) await build();

const port = Number(process.env.DEBRO_HTTP_FIXTURE_PORT ?? 3199);
const origin = `http://127.0.0.1:${port}`;
async function assertCanaryStartupRejected() {
  const invalid = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: { ...env, DEBRO_ENVIRONMENT: "gecko-mainnet", VERCEL_GIT_COMMIT_REF: "gecko-mainnet", VERCEL_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  invalid.stdout.resume();
  let stderr = "";
  invalid.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4096); });
  const exited = new Promise(resolve => invalid.once("exit", resolve));
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (invalid.exitCode !== null) {
        assert.ok(stderr.includes("invalid-canary-environment"), "Canary startup must fail on environment isolation");
        return;
      }
      const response = await fetch(origin + "/api/portfolio", { signal: AbortSignal.timeout(1000) }).catch(() => null);
      if (response) {
        await response.body?.cancel();
        assert.ok(response.status >= 500, "An invalid canary must refuse application traffic");
        if (stderr.includes("invalid-canary-environment")) return;
      }
      await pause(100);
    }
    assert.fail("Invalid canary did not report an environment isolation result");
  } finally {
    if (invalid.exitCode === null) invalid.kill("SIGTERM");
    await exited;
  }
}
await assertCanaryStartupRejected();

const server = spawn(process.execPath, ["--import", preload, next, "start", "--hostname", "127.0.0.1", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
// Deliberately do not print server logs, cookies or synthetic tokens.
server.stdout.resume();
server.stderr.resume();
const now = Math.floor(Date.now() / 1000);
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(claims = {}, key = keys.privateKey) {
  const input = `${encode({ alg: "ES256", typ: "JWT", kid: "offline" })}.${encode({
    aud: appId, iss: "privy.io", sub: "did:privy:offline-a", sid: "offline-a", iat: now, exp: now + 300, ...claims,
  })}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
let passed = 1; // Invalid canary startup above.
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error("Offline server exited before becoming ready (port may already be in use)");
    try { ready = (await fetch(origin + "/api/auth/session")).status === 401; } catch { /* starting */ }
    if (ready) break;
    await pause(200);
  }
  assert.ok(ready, "Offline server must start with configured authentication");
  const a = token();
  const b = token({ sub: "did:privy:offline-b", sid: "offline-b" });
  const bad = [undefined, "malformed", token({ exp: now - 5 }), token({ aud: "wrong-app" }), token({ iss: "wrong-issuer" }), token({ sid: undefined }), token({}, generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey)];
  const request = (path, cookie, headers = {}) => fetch(origin + path + (headers.RSC ? "?_rsc" : ""), { redirect: "manual", headers: { ...(cookie ? { Cookie: `privy-token=${cookie}` } : {}), ...headers } });
  if (existsSync("app/(application)/debro-direct/page.tsx")) {
    const response = await request("/debro-direct");
    assert.equal(response.status, 200);
    assert.match(await response.text(), /direct-shellMain/u);
    passed++;
  }
  for (const path of ["/missing-404-check", "/missing-404-check/nested", "/design-preview/missing-404-check"]) {
    for (const value of [undefined, a]) {
      const response = await request(path, value);
      const body = await response.text();
      assert.equal(response.status, 404, `${path}: native 404 status`);
      assert.match(body, /Page not found \| DeBro/u);
      assert.match(body, /not-found-number/u);
      assert.match(body, /noindex/u);
      assert.ok(!response.headers.has("location"));
      for (const marker of ["broker-header", "skip-link", "NEXT_REDIRECT", "privy-providerLogo"]) assert.ok(!body.includes(marker), `${path}: unexpected ${marker}`);
      passed++;
    }
  }
  for (const value of [undefined, a]) {
    const response = await request("/assets/missing-404-check", value);
    const body = await response.text();
    if (process.env.DEBRO_OFFLINE_CATALOG_MODE !== "error") {
      // A request-time catalog lookup may follow Next's streamed 200 + noindex convention.
      assert.ok([200, 404].includes(response.status));
      assert.match(body, /not-found-number/u);
      assert.match(body, /noindex/u);
      assert.ok(!body.includes("NEXT_REDIRECT"), "Confirmed absence must precede login redirection");
    } else {
      assert.ok(!body.includes('<p class="not-found-number"'), "Provider outage cannot establish absence");
    }
    passed++;
  }
  for (const path of ["/", "/login"]) {
    const response = await request(path);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.ok(!body.includes('<p class="not-found-number"'));
    passed++;
  }
  for (const value of bad) {
    const response = await request("/api/auth/session", value);
    assert.equal(response.status, 401);
    assert.match(response.headers.get("cache-control"), /no-store/u);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
    passed++;
  }
  const cacheScopes = new Map();
  for (const [value, expected] of [[a, "did:privy:offline-a"], [b, "did:privy:offline-b"], [a, "did:privy:offline-a"]]) {
    const response = await request("/api/auth/session", value);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { user: { id: expected }, expiresAt: now + 300 });
    const scope = response.headers.get("x-debro-session-scope");
    assert.match(scope ?? "", /^[a-f0-9]{64}$/u);
    if (cacheScopes.has(expected)) assert.equal(scope, cacheScopes.get(expected));
    cacheScopes.set(expected, scope);
    assert.match(response.headers.get("cache-control"), /no-store/u);
    passed++;
  }
  assert.equal(new Set(cacheScopes.values()).size, 2);
  assert.equal((await request("/api/auth/session", a, { Authorization: "Bearer malformed" })).status, 401);
  assert.equal((await request("/api/auth/session", undefined, { Authorization: `Bearer ${b}` })).status, 200);
  passed += 2;
  for (const path of ["/api/trading/canary-balance", "/api/trading/reference-costs"]) {
    const response = await request(path);
    assert.equal(response.status, 401);
    assert.match(response.headers.get("cache-control"), /private.*no-store/u);
    passed++;
  }
  for (const value of bad) {
    const response = await request("/api/assets/prices?asset=aaplx", value);
    assert.equal(response.status, 401); assert.match(response.headers.get("cache-control"), /no-store/u); passed++;
  }
  for (const value of bad) {
    const response = await request("/api/assets/catalog", value);
    assert.equal(response.status, 401); assert.match(response.headers.get("cache-control"), /no-store/u); passed++;
  }
  assert.equal((await request("/api/assets/catalog", a, { Authorization: "Bearer malformed" })).status, 401); passed++;
  for (const value of bad) {
    const response = await request("/api/assets/market-data", value);
    assert.equal(response.status, 401); assert.match(response.headers.get("cache-control"), /private.*no-store/u); passed++;
  }
  for (const authorization of ["Bearer malformed", "malformed"]) {
    const response = await request("/api/assets/market-data", a, { Authorization: authorization });
    assert.equal(response.status, 401); assert.match(response.headers.get("cache-control"), /no-store/u); passed++;
  }
  const market = await request("/api/assets/market-data", a);
  assert.equal(market.status, 200); assert.match(market.headers.get("cache-control"), /private.*no-store/u);
  assert.ok((await market.json()).assets.every(asset =>
    asset.network === "solana-mainnet" && asset.indicativePriceUsd === null && "returns" in asset)); passed++;
  const currentMarketPath = "/api/assets/market-data?history=0&asset=aaplx";
  assert.equal((await request(currentMarketPath)).status, 401); passed++;
  const currentMarket = await request(currentMarketPath, a);
  assert.equal(currentMarket.status, 200);
  assert.match(currentMarket.headers.get("cache-control"), /private.*no-store/u);
  const { assets: currentAssets } = await currentMarket.json();
  assert.deepEqual(currentAssets.map(asset => asset.assetId), ["aaplx"]);
  assert.ok(currentAssets.every(asset => !("returns" in asset) && !("sparkline7d" in asset))); passed++;
  assert.equal((await request(currentMarketPath + "&history=0", a)).status, 400); passed++;

  const quotePath = "/api/trading/quote?assetId=aaplx&direction=buy&inputAtoms=10000000";
  for (const value of bad) {
    const response = await request(quotePath, value);
    assert.equal(response.status, 401);
    assert.match(response.headers.get("cache-control"), /private.*no-store/u);
    passed++;
  }
  assert.equal((await request(quotePath, a, { Authorization: "Bearer malformed" })).status, 401); passed++;
  assert.equal((await request(quotePath + "&network=devnet", a)).status, 400); passed++;
  const sellQuotePath = "/api/trading/quote?assetId=aaplx&direction=sell&inputQuantity=0.1";
  assert.equal((await request(sellQuotePath)).status, 401); passed++;
  for (const path of [sellQuotePath + "&inputAtoms=1", sellQuotePath.replace("direction=sell", "direction=buy"),
    sellQuotePath.replace("0.1", "-1"), sellQuotePath.replace("0.1", "0"), sellQuotePath + "&network=devnet"]) {
    const response = await request(path, a);
    assert.equal(response.status, 400);
    assert.match(response.headers.get("cache-control"), /no-store/u);
    passed++;
  }
  const chartPage = await request("/assets/aaplx", a);
  assert.doesNotMatch(await chartPage.text(), /embed-widget-advanced-chart\.js/u);
  passed++;
  for (const path of ["/api/trading/order", "/api/trading/approval", "/api/trading/execute", "/api/trading/reconcile"]) {
    assert.equal((await request(path, a)).status, 404);
    passed++;
  }
  assert.equal((await fetch(origin + quotePath, { method: "POST", headers: { Cookie: `privy-token=${a}` } })).status, 405);
  passed++;
  // canary-operation and investment-plan return 404 (not found/unavailable in offline mode)
  // canary-review returns 400 for invalid request body (empty {})
  for (const path of ["/api/trading/canary-operation", "/api/trading/investment-plan"]) {
    const response = await fetch(origin + path, { method: "POST", headers: {
      Cookie: `privy-token=${a}`, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin",
    }, body: path.endsWith("/investment-plan") ? JSON.stringify({
      wallet: "11111111111111111111111111111111", assetId: "aaplx", inputAtoms: "10000000",
      direction: "buy",
    }) : "{}" });
    assert.equal(response.status, 404);
    assert.match(response.headers.get("cache-control"), /private.*no-store/u);
    passed++;
  }
  {
    const response = await fetch(origin + "/api/trading/canary-review", { method: "POST", headers: {
      Cookie: `privy-token=${a}`, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin",
    }, body: "{}" });
    assert.equal(response.status, 400); // invalid request body
    assert.match(response.headers.get("cache-control"), /private.*no-store/u);
    passed++;
  }
  for (const action of ["approve", "sign", "submit", "decline", "status", "current"]) {
    const response = await fetch(origin + "/api/trading/canary-operation", { method: "POST", headers: {
      Cookie: `privy-token=${a}`, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin",
    }, body: JSON.stringify({ action, wallet: "11111111111111111111111111111111",
      operationId: "00000000-0000-4000-8000-000000000001", key: "offline-review" }) });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "unavailable" });
    passed++;
  }
  const missingJupiter = await request(quotePath, undefined, { Authorization: `Bearer ${b}` });
  assert.equal(missingJupiter.status, 503);
  assert.match(missingJupiter.headers.get("cache-control"), /private.*no-store/u);
  assert.deepEqual(await missingJupiter.json(), { error: "quote_service_unavailable" });
  passed++;

  for (const value of bad) {
    const response = await request("/api/portfolio", value);
    assert.equal(response.status, 401); assert.match(response.headers.get("cache-control"), /no-store/u); passed++;
  }
  assert.equal((await request("/api/portfolio", a, { Authorization: "Bearer malformed" })).status, 401); passed++;
  assert.equal((await request("/api/portfolio?address=untrusted", a)).status, 400); passed++;
  const association = await request("/api/portfolio?view=association", a);
  assert.equal(association.status, 200);
  assert.match(association.headers.get("cache-control"), /private.*no-store/u);
  const associated = await association.json();
  assert.deepEqual(Object.keys(associated).sort(), ["associatedWallets", "associationVerifiedAt"]);
  assert.ok(associated.associationVerifiedAt > 0);
  assert.equal((await request("/api/portfolio?view=association")).status, 401);
  assert.equal((await request("/api/portfolio?view=association&address=untrusted", a)).status, 400);
  assert.equal((await request("/api/assets/market-data?asset=unverified", a)).status, 400);
  passed += 4;
  const portfolio = await request("/api/portfolio", a);
  assert.match(portfolio.headers.get("cache-control"), /no-store/u);
  {
    assert.equal(portfolio.status, 200);
    const data = await portfolio.json();
    assert.deepEqual(associated.associatedWallets, data.associatedWallets);
    assert.equal(data.walletCount, process.env.DEBRO_OFFLINE_PORTFOLIO_MODE === "multi" ? 2 : 1); assert.equal(data.cluster, "devnet");
    const failedFunds = ["rpc-error", "balance-error"].includes(process.env.DEBRO_OFFLINE_PORTFOLIO_MODE);
    assert.deepEqual(data.associatedWallets, ["SysvarC1ock11111111111111111111111111111111", ...(process.env.DEBRO_OFFLINE_PORTFOLIO_MODE === "multi" ? ["SysvarRent111111111111111111111111111111111"] : [])]);
    assert.equal(data.fundsStatus, failedFunds ? "unavailable" : "fresh");
    assert.equal(data.positionsStatus, failedFunds || process.env.DEBRO_OFFLINE_CATALOG_MODE === "error" ? "unavailable" : "fresh");
    if (failedFunds) assert.equal(data.solLamports, undefined);
    else assert.equal(data.solLamports, ["populated", "partial", "balance-positive"].includes(process.env.DEBRO_OFFLINE_PORTFOLIO_MODE) ? "1250000000" : process.env.DEBRO_OFFLINE_PORTFOLIO_MODE === "multi" ? "2500000000" : "0");
    // The default isolated fixture has no balances; the dedicated Home evidence
    // server opts into synthetic positive holdings through this variable.
    if (["populated", "partial"].includes(process.env.DEBRO_OFFLINE_PORTFOLIO_MODE)) assert.ok(data.positions.length > 0);
    else assert.deepEqual(data.positions, []);
  }
  passed++;
  const catalogResponse = await request("/api/assets/catalog", a);
  assert.equal(catalogResponse.status, 200);
  assert.match(catalogResponse.headers.get("cache-control"), /no-store/u);
  const catalogData = await catalogResponse.json();
  assert.equal(catalogData.cluster, "devnet");
  if (process.env.DEBRO_OFFLINE_CATALOG_MODE !== "error") {
    assert.ok(catalogData.assets.some(asset => asset.ticker === "TEST27p"));
    const apple = catalogData.assets.find(asset => asset.ticker === "AAPLx");
    assert.equal(apple.verification, "verified");
    assert.equal(apple.mint, "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc");
  } else assert.equal(catalogData.status, "error");
  passed++;
  const quotes = await request("/api/assets/prices?asset=aaplx&asset=spyx", a);
  if (process.env.DEBRO_OFFLINE_CATALOG_MODE === "error") {
    assert.equal(quotes.status, 503);
  } else {
    assert.equal(quotes.status, 200);
    const data = await quotes.json();
    assert.equal(data.currency, "USD"); assert.equal(data.indicative, true);
    assert.equal(data.quotes.find(quote => quote.id === "aaplx").priceUsd, 353.085);
    assert.equal(data.quotes.find(quote => quote.id === "spyx").priceUsd, null);
  }
  assert.match(quotes.headers.get("cache-control"), /no-store/u); passed++;
  assert.equal((await request("/api/assets/prices?asset=..", a)).status, 400); passed++;
  assert.equal((await request("/api/assets/prices?asset=aaplx", a, { Authorization: "Bearer malformed" })).status, 401); passed++;
  const routes = ["/", "/discover", "/portfolio", "/assets/apple"];
  for (const path of routes) {
    for (const headers of [{}, { RSC: "1" }]) {
      for (const value of [undefined, "malformed", token({ exp: now - 5 })]) {
        const response = await request(path, value, headers);
        const body = await response.text();
        assert.ok(new URL(response.headers.get("location") || response.headers.get("x-nextjs-redirect") || "/", origin).pathname === "/login" || /NEXT_REDIRECT|http-equiv="refresh"/u.test(body), `${path}: denied response status=${response.status} rsc=${Boolean(headers.RSC)} location=${response.headers.get("location")} length=${body.length}`);
        for (const privateMarker of ["Estimated xStock holdings value", "Invested assets", "home-invested", "Explore the market", "broker-tableToolbar", "broker-detailIdentity", "did:privy:offline-", "TEST27p", "CH1436219187"]) {
          assert.ok(!body.includes(privateMarker), `${path}: denied response leaked brokerage content`);
        }
        assert.match(response.headers.get("cache-control"), /no-store/u);
        passed++;
      }
      for (const [value, expected, other] of [[a, "did:privy:offline-a", "did:privy:offline-b"], [b, "did:privy:offline-b", "did:privy:offline-a"]]) {
        const response = await request(path, value, headers);
        const body = await response.text();
        assert.ok(body.includes(expected), `${path}: verified identity missing`);
        assert.ok(!body.includes(other), `${path}: another identity leaked`);
        // Catalog metadata now comes exclusively from the separately authorized
        // API above. HTML/RSC still require their own request-time verification.
        if (path.includes("/discover") || path.includes("/assets/")) assert.ok(!body.includes("/demo-assets/"), "No static fixture metadata fallback");
        assert.ok(!body.includes("NEXT_REDIRECT"), `${path}: valid request redirected`);
        assert.match(response.headers.get("cache-control"), /no-store/u);
        passed++;
      }
    }
  }
  {
    const response = await request("/", a);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.ok(!body.includes("Welcome to DeBro"), "Returning verified user must receive canonical Home, not the login card");
    passed++;
  }
  {
    const response = await request("/login", a);
    const body = await response.text();
    assert.ok(response.headers.get("location") === "/" || /NEXT_REDIRECT|http-equiv="refresh"/u.test(body));
    assert.ok(!body.includes("Welcome to DeBro"), "Returning verified user must not receive the login card");
    passed++;
  }
  console.log(`${passed} offline HTTP checks passed against the built application: official SDK verification, HTML/RSC authorization, API isolation and neutral redirects. No live sessions or external services used.`);
  if (process.argv.includes("--serve-browser")) {
    const cookiePath = "/tmp/debro-xstocks-browser-cookie.txt";
    writeFileSync(cookiePath, `privy-token=${a}; Path=/; SameSite=Lax`, { mode: 0o600 });
    console.log(`Synthetic browser server ready at ${origin}; cookie file: ${cookiePath}. Stop this process after inspection.`);
    await new Promise(resolve => process.once("SIGTERM", resolve));
    unlinkSync(cookiePath);
  }
} finally {
  server.kill("SIGTERM");
  await new Promise(resolve => { if (server.exitCode !== null) resolve(); else server.on("exit", resolve); });
}
