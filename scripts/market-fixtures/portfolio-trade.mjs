import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const portfolioPath = "/api/portfolio";
const referencePath = "/api/trading/reference-costs";
const operationPath = "/api/trading/canary-operation";
const detailPath = "/assets/aaplx?network=mainnet";
const operationId = "00000000-0000-4000-8000-000000000315";
const serverOnlyMarkers = [
  "fixture-only", "offline-jupiter", "offline-coingecko", "synthetic-canary-secret",
];

function replace(text, before, after) {
  assert.ok(text.includes(before), "The scratch fixture injection seam changed");
  return text.replace(before, after);
}

/** Only writes files in the disposable production-build copy. */
export async function preparePortfolioTradeFixture({ root, fixture, env }) {
  const relativeFixture = "tests/fixtures/jupiter-portfolio.mts";
  mkdirSync(join(fixture, "tests/fixtures"), { recursive: true });
  cpSync(join(root, relativeFixture), join(fixture, relativeFixture));
  const { portfolioFixtureWallets } = await import("../../tests/fixtures/jupiter-portfolio.mts");
  // Exercise selected-wallet UI branches in the local scratch process. The
  // existing runtime validator still runs, with trading switched off.
  Object.assign(env, {
    NEXT_PUBLIC_DEBRO_CANARY: "true", NEXT_PUBLIC_PRIVY_CLIENT_ID: "synthetic-browser-client",
    VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview", VERCEL_GIT_COMMIT_REF: "gecko-mainnet",
    VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "franRappazzini", VERCEL_GIT_REPO_SLUG: "debro-app",
    DEBRO_ENVIRONMENT: "gecko-mainnet",
    DEBRO_CANARY_NETWORK: "mainnet", DEBRO_CANARY_READ_ONLY: "true", DEBRO_MAINNET_TRADING_ENABLED: "false",
    DEBRO_CANARY_PRIVY_APP_ID: env.NEXT_PUBLIC_PRIVY_APP_ID, DEBRO_CANARY_PRIVY_APP_SECRET: "synthetic-canary-secret",
    DEBRO_CANARY_JUPITER_API_KEY: "offline-jupiter", DEBRO_CANARY_COINGECKO_API_KEY: "offline-coingecko",
    DEBRO_CANARY_RPC_URL: "https://rpc.invalid",
    DEBRO_CANARY_DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:1/offline?sslmode=require",
  });
  const upstream = join(fixture, "scripts/market-fixtures/upstream.mjs");
  writeFileSync(upstream, replace(readFileSync(upstream, "utf8"), "usdPrice: 127.125",
    "usdPrice: mint === [...references.keys()][0] ? 150 : references.has(mint) ? 0.75 : 127.125"));

  const provider = join(fixture, "lib/market-data/reference-cost-provider.ts");
  writeFileSync(provider, 'export type ReferenceCostProvider = "coingecko" | "jupiter-price-v3";\n' +
    'export function getReferenceCostProvider(): ReferenceCostProvider { return "jupiter-price-v3"; }\n');

  const sdk = join(fixture, "scripts/auth-fixtures/offline-privy-client.mjs");
  writeFileSync(sdk, replace(readFileSync(sdk, "utf8"), "logout: noop", `logout: async () => {
    sessionStorage.removeItem("debro-market-test-token");
    await fetch("/__fixture/logout", { method: "POST" });
  }`));
  writeFileSync(join(fixture, "app/api/portfolio/route.ts"), `
import { connection, type NextRequest } from "next/server";
import { verifyIdentity } from "@/lib/auth/server";
import { sessionCacheScope } from "@/lib/auth/identity.mts";
import { fixtureAdapters } from "@/lib/market-data/web-server";
import { createJupiterPortfolioHandler } from "@/lib/portfolio/jupiter-portfolio.mts";
import { privateHeaders } from "@/lib/portfolio/api.mts";
import { createPortfolioFixtureRpc, portfolioFixtureAssets, portfolioFixtureBasis, portfolioFixtureWallets }
  from "@/tests/fixtures/jupiter-portfolio.mts";

const { rpc, state } = createPortfolioFixtureRpc();
state.activatesAt = Math.floor(Date.now() / 1000) + 3600;
let currentFixtureCase: string | null = null;
const resolve = async (userId: string) => userId === "did:privy:offline-a" ? portfolioFixtureWallets : [];
const createHandler = () => createJupiterPortfolioHandler({ verify: verifyIdentity, resolve, rpc, price: fixtureAdapters.price,
  priceBasis: observation => observation.value.identity.mint === portfolioFixtureAssets[1].mint
    ? null : portfolioFixtureBasis(observation),
});
let handle = createHandler();
export async function GET(request: NextRequest) {
  await connection();
  const fixtureCase = request.headers.get("x-debro-fixture-case");
  if (fixtureCase !== currentFixtureCase) {
    currentFixtureCase = fixtureCase;
    state.slot = BigInt(120);
    state.depositAtoms = "0";
    // Each viewport is a separate scenario with a fresh local wallet quota.
    handle = createHandler();
  }
  const cookie = request.cookies.get("privy-token")?.value;
  if (request.nextUrl.search === "?view=association") {
    const header = request.headers.get("authorization");
    const identity = await verifyIdentity(header === null ? cookie : /^Bearer ([^\\s]+)$/u.exec(header)?.[1]);
    if (!identity) return Response.json({ error: "unauthorized" }, { status: 401, headers: privateHeaders });
    return Response.json({
      associatedWallets: await resolve(identity.userId), associationVerifiedAt: Date.now(),
      sessionScope: sessionCacheScope(identity), expiresAt: identity.expiresAt, network: "mainnet",
      mainnetFunding: false, mainnetWithdraw: false,
    }, { headers: privateHeaders });
  }
  if (request.nextUrl.searchParams.get("minSlot") === "121") {
    state.slot = BigInt(121);
    state.depositAtoms = "50000000";
  }
  return handle(request, cookie);
}
`);
  writeFileSync(join(fixture, "app/api/trading/reference-costs/route.ts"), `
import { connection, type NextRequest } from "next/server";
import { verifyIdentity } from "@/lib/auth/server";
import { fixtureAdapters } from "@/lib/market-data/web-server";
import { readJupiterReferenceCosts } from "@/lib/market-data/jupiter/reference-costs.mts";
import { privateHeaders } from "@/lib/portfolio/api.mts";
import { portfolioFixtureBasis } from "@/tests/fixtures/jupiter-portfolio.mts";

export async function GET(request: NextRequest) {
  await connection();
  const header = request.headers.get("authorization");
  const identity = await verifyIdentity(header === null ? request.cookies.get("privy-token")?.value
    : /^Bearer ([^\\s]+)$/u.exec(header)?.[1]);
  if (!identity) return Response.json({ error: "unauthorized" }, { status: 401, headers: privateHeaders });
  const result = await readJupiterReferenceCosts({
    price: fixtureAdapters.price, basisForPrice: portfolioFixtureBasis, signal: request.signal,
  });
  return Response.json(result, { headers: privateHeaders });
}
`);
  return portfolioFixtureWallets;
}

function reviewedOrder(inputAtoms) {
  const presentedAt = Date.now();
  const terms = {
    inputAtoms, outputAtoms: "50000000", minimumOutputAtoms: "45000000",
    expiresAt: presentedAt + 30_000, priceImpactBps: 37, returnedSlippageBps: 50,
    display: {
      input: "1", output: "0.5", minimum: "0.45", orderPrice: "2", tradingRate: "0.01",
      additionalFees: "0", totalSettlement: "1",
    },
  };
  return { operationId, canConfirm: false, presentedAt, terms };
}

function tradeBalance(wallet) {
  const checkedAt = Date.now();
  const evidence = { wallet, cluster: "mainnet", verifiedAt: checkedAt, validUntil: checkedAt + 60_000 };
  return {
    assetId: "aaplx", planningAvailable: true, confirmationAvailable: true,
    buy: { ...evidence, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", availableAtoms: "1234567" },
    sell: { ...evidence, availableAtoms: "0" },
  };
}

function finalizedOrder() {
  return {
    operationId, status: "finalized", stage: "investment-finalized", wasPending: true, settlementSlot: "121",
    settlement: { direction: "buy", input: "1", output: "0.5", additional: "2", nativeCosts: "0.001", scaled: false },
  };
}

export async function checkPortfolioTrade({ browser, origin, token, wallets, readLog }) {
  const results = [];
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 }, extraHTTPHeaders: { "x-debro-fixture-case": String(width) },
    });
    const referenceGate = Promise.withResolvers();
    try {
      await context.addCookies([{ name: "privy-token", value: token, url: origin, httpOnly: true }]);
      await context.addInitScript(value => {
        if (!sessionStorage.getItem("debro-market-logged-out")) sessionStorage.setItem("debro-market-test-token", value);
      }, token);
      await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
      await context.route(origin + "/__fixture/logout", route => route.fulfill({ status: 204, headers: {
        "set-cookie": "privy-token=; Max-Age=0; Path=/; HttpOnly",
      } }));
      let finalized = false;
      const operationActions = [];
      const reviewRequests = [];
      const browserRequests = [];
      const checkedResponses = [];
      const providerOffset = readLog().length;
      await context.route(origin + "/api/trading/**", async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === referencePath) {
          await referenceGate.promise;
          return width === 390 ? route.fulfill({ status: 503 }) : route.continue();
        }
        if (url.pathname === "/api/trading/canary-balance") {
          return route.fulfill({ json: tradeBalance(url.searchParams.get("wallet")) });
        }
        if (url.pathname === "/api/trading/canary-review") {
          const body = request.postDataJSON();
          reviewRequests.push(body);
          return route.fulfill({ json: reviewedOrder(body.inputAtoms) });
        }
        if (url.pathname === operationPath) {
          const { action, wallet } = request.postDataJSON();
          operationActions.push(action);
          if (action !== "current" && action !== "status") return route.fulfill({ status: 403 });
          return route.fulfill({ json: finalized && wallet === wallets[0] ? finalizedOrder() : { operationId: null } });
        }
        return route.fulfill({ status: 503 });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      page.on("request", request => {
        const { pathname, search } = new URL(request.url());
        if (pathname === portfolioPath || pathname === referencePath || pathname === "/api/assets/market-data") {
          browserRequests.push({ pathname, search });
        }
      });
      page.on("response", response => {
        const { pathname } = new URL(response.url());
        const bundle = pathname.startsWith("/_next/static/") && pathname.endsWith(".js");
        const content = response.headers()["content-type"]?.split(";")[0];
        const rendered = content === "text/html" || content === "text/x-component";
        if (response.ok() && response.url().startsWith(origin + "/") &&
            (bundle || rendered || pathname === portfolioPath || pathname === referencePath ||
            pathname === "/api/assets/market-data")) {
          checkedResponses.push(response.text().then(text => ({
            bundle, content, pathname, leaked: serverOnlyMarkers.some(marker => text.includes(marker)),
          }), () => null));
        }
      });
      const navigate = async destination => {
        await page.locator(`a[href="${destination}"]:visible`).first().click();
        await page.waitForURL(url => url.pathname + url.search === destination);
      };
      const fit = async () => assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `overflow at ${width}px`,
      );
      const chooseWallet = async wallet => {
        const select = page.getByLabel("Selected wallet", { exact: true });
        if (!await select.isVisible()) await page.getByRole("button", { name: "Account", exact: true }).click();
        await select.selectOption(wallet);
        await page.keyboard.press("Escape");
      };
      const holding = ticker => page.locator(".portfolio-desktop tbody tr:visible, .portfolio-mobile-row:visible").filter({ hasText: ticker });
      await page.goto(origin);
      await page.getByText("$127.13", { exact: true }).first().waitFor();
      await navigate("/portfolio");
      await chooseWallet(wallets[0]);
      await holding("TSLAx").waitFor();
      await holding("AAPLx").getByText(/\$190\.69/).waitFor();
      assert.equal(await page.locator("[data-has-allocation]").count(), 0);
      await fit();

      const beforeSwitch = readLog().length;
      const marketReads = () => browserRequests.filter(request => request.pathname === "/api/assets/market-data").length;
      const browserMarketBeforeSwitch = marketReads();
      await chooseWallet(wallets[1]);
      await holding("AAPLx").getByText(/\$101\.70/).waitFor();
      await holding("TSLAx").waitFor({ state: "hidden" });
      assert.equal(readLog().length, beforeSwitch, "warm wallet change fetched upstream market data");
      assert.equal(marketReads(), browserMarketBeforeSwitch, "warm wallet change fetched the browser market query");
      await chooseWallet(wallets[0]);
      await holding("TSLAx").waitFor();
      const beforeTrade = readLog().length;
      await navigate(detailPath);
      const ticket = page.locator(".ds-ticket");
      const amount = ticket.locator("input").first();
      await amount.fill("0.5");
      await amount.fill("1");
      await page.waitForFunction(() => document.querySelector(".ds-ticket input")?.value === "1");
      await page.bringToFront();
      await page.waitForFunction(() => !document.hidden && [...document.querySelectorAll(".ds-ticket button")]
        .some(button => button.textContent.trim() === "Review order" && !button.disabled));
      await ticket.getByRole("button", { name: "Review order", exact: true }).press("Enter");
      const confirmation = ticket.getByRole("button", { name: "Confirm buy", exact: true });
      await confirmation.waitFor().catch(async error => {
        const stage = await ticket.getAttribute("data-ticket-kind");
        const hidden = await page.evaluate(() => document.hidden);
        throw new Error(`Trade review did not open at ${width}px (stage: ${stage}, hidden: ${hidden}, requests: ${reviewRequests.length})`, { cause: error });
      });
      assert.equal(await confirmation.isDisabled(), true);
      assert.deepEqual(reviewRequests.map(({ wallet, direction, inputAtoms }) => ({ wallet, direction, inputAtoms })),
        [{ wallet: wallets[0], direction: "buy", inputAtoms: "1000000" }]);
      await ticket.getByText("Order details", { exact: true }).click();
      await ticket.getByText(/0\.45 AAPLx/).waitFor();
      assert.equal(browserRequests.filter(request => request.pathname === referencePath).length, 0);
      await fit();

      await navigate("/portfolio");
      finalized = true;
      await navigate(detailPath);
      const completion = page.getByRole("dialog", { name: "Investment complete" });
      await completion.getByText(/0\.001 SOL.*Indicative USD estimate unavailable/).waitFor();
      assert.doesNotMatch(await completion.innerText(), /≈|2\.00 USDC/);
      const referenceResponse = page.waitForResponse(origin + referencePath);
      referenceGate.resolve();
      assert.equal((await referenceResponse).status(), width === 390 ? 503 : 200);
      if (width === 390) {
        await completion.getByText(/0\.001 SOL.*Indicative USD estimate unavailable/).waitFor();
        assert.doesNotMatch(await completion.innerText(), /≈|2\.00 USDC/);
      } else {
        await completion.getByText("≈ 0.15 USD", { exact: true }).waitFor();
        await completion.getByText("Cost details", { exact: true }).click();
        await completion.getByText("0.001 SOL", { exact: true }).waitFor();
        await completion.getByText("≈ 0.20 USDC", { exact: true }).waitFor();
      }
      await completion.getByRole("button", { name: "View portfolio" }).click();
      await page.waitForURL("**/portfolio");
      await holding("AAPLx").getByText(/\$254\.25/).waitFor();
      assert.equal(browserRequests.filter(request => request.pathname === referencePath).length, 1);
      const scopedRefreshes = browserRequests.filter(request => request.pathname === portfolioPath && request.search.includes("minSlot=121"));
      assert.equal(scopedRefreshes.length, 1);
      assert.equal(new URLSearchParams(scopedRefreshes[0].search).get("asset"), "aaplx");
      assert.equal(readLog().length, beforeTrade, "trade review and finalized references should reuse warm observations");
      assert.ok(operationActions.length && operationActions.every(action => action === "current" || action === "status"));

      await page.evaluate(() => sessionStorage.setItem("debro-market-logged-out", "1"));
      await page.getByRole("button", { name: "Account", exact: true }).click();
      await page.getByRole("button", { name: "Sign out", exact: true }).click();
      await page.waitForURL("**/login");
      await holding("AAPLx").waitFor({ state: "hidden" });
      assert.equal((await context.request.get(origin + portfolioPath)).status(), 401);
      const responses = (await Promise.all(checkedResponses)).filter(Boolean);
      assert.ok(responses.some(response => response.bundle), "No browser bundles inspected");
      for (const content of ["text/html", "text/x-component"]) {
        assert.ok(responses.some(response => response.content === content), `No ${content} payloads inspected`);
      }
      for (const endpoint of [portfolioPath, "/api/assets/market-data", ...(width === 390 ? [] : [referencePath])]) {
        assert.ok(responses.some(response => response.pathname === endpoint), "An expected private response was not inspected");
      }
      assert.equal(responses.some(response => response.leaked), false, "Server-only fixture marker reached browser");
      assert.equal(readLog().slice(providerOffset).filter(call => call === "coingecko").length, 0);
      const report = { width, warmSwitchProviderRequests: 0, referenceRequests: 1, referenceStatus: width === 390 ? 503 : 200, pendingNativeOnly: true, scopedRefreshes: 1,
        reviewRequests: reviewRequests.length, signingOrSubmissionRequests: 0, logoutProtectedStatus: 401,
        tradeLifecycleProviderRequests: 0, candidateCoinGeckoRequests: 0, checkedBrowserResponses: responses.length, leakedServerMarkers: 0 };
      results.push(report);
      console.log(JSON.stringify(report));
    } finally {
      referenceGate.resolve();
      await context.close();
    }
  }
  return results;
}
