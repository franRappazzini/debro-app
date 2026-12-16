import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export async function prepareDevelopmentReadsFixture({ root, fixture, env }) {
  const { portfolioFixtureWallets: wallets } = await import("../../tests/fixtures/jupiter-portfolio.mts");
  mkdirSync(join(fixture, "tests/fixtures"), { recursive: true });
  cpSync(join(root, "tests/fixtures/jupiter-portfolio.mts"), join(fixture, "tests/fixtures/jupiter-portfolio.mts"));
  Object.assign(env, {
    VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview", VERCEL_GIT_COMMIT_REF: "development",
    VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "franRappazzini", VERCEL_GIT_REPO_SLUG: "debro-app",
    DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: "true", NEXT_PUBLIC_PRIVY_CLIENT_ID: "synthetic-client",
    DEBRO_DEVELOPMENT_PRIVY_APP_ID: env.NEXT_PUBLIC_PRIVY_APP_ID, DEBRO_DEVELOPMENT_PRIVY_CLIENT_ID: "synthetic-client",
    DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: "synthetic-development-secret", DEBRO_DEVELOPMENT_RPC_URL: "https://development.rpc.invalid/access-fixture",
    DEBRO_DEVELOPMENT_RPC_ORIGIN: "https://development.rpc.invalid", JUPITER_API_KEY: "fixture-key-must-not-be-used",
    PRIVY_API_BASE_URL: "https://unexpected-privy-origin.invalid", PRIVY_API_LOG: "debug",
  });
  env.DEBRO_DEVELOPMENT_RPC_URL_SHA256 = createHash("sha256").update(env.DEBRO_DEVELOPMENT_RPC_URL).digest("hex");
  const sdk = join(fixture, "scripts/auth-fixtures/offline-privy-client.mjs");
  writeFileSync(sdk, readFileSync(sdk, "utf8")
    .replace("linkedAccounts: []", `linkedAccounts: ${JSON.stringify(wallets.map(address => ({ type: "wallet", chainType: "solana", address })))}`)
    .replace("{ children }) { return children; }", `{ children, appId, clientId, config }) {
      if (appId !== ${JSON.stringify(env.NEXT_PUBLIC_PRIVY_APP_ID)} || clientId !== "synthetic-client" ||
          config.externalWallets.solana.chain !== "solana:mainnet" || config.embeddedWallets.solana.createOnLogin !== "off") {
        throw new Error("Browser received the wrong Development Privy profile");
      }
      return children;
    }`)
    .replace("logout: noop", `linkWallet: noop, logout: async () => {
      sessionStorage.removeItem("debro-market-test-token");
      await fetch("/__fixture/logout", { method: "POST" });
    }`));
  const preload = join(fixture, "scripts/market-fixtures/development-reads-upstream.mjs");
  writeFileSync(preload, `
import "./upstream.mjs";
import { appendFileSync } from "node:fs";
import { createPortfolioFixtureRpc, portfolioFixtureWallets } from "../../tests/fixtures/jupiter-portfolio.mts";
const upstream = globalThis.fetch;
const { rpc, state } = createPortfolioFixtureRpc();
state.activatesAt = Math.floor(Date.now() / 1000) + 3600;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.origin === "https://api.privy.io" && decodeURIComponent(url.pathname) === "/v1/users/did:privy:offline-a") {
    if (init.redirect !== "error") throw new Error("Unpinned Privy transport");
    return Response.json({ id: "did:privy:offline-a", linked_accounts: portfolioFixtureWallets.map(address =>
      ({ type: "wallet", chain_type: "solana", address, wallet_client: "unknown" })) });
  }
  if (url.origin === "https://api.jup.ag") throw new Error("Unexpected Jupiter request");
  if (url.href !== process.env.DEBRO_DEVELOPMENT_RPC_URL) return upstream(input, init);
  if (init.redirect !== "error") throw new Error("Unpinned RPC transport");
  const { method, id, params = [] } = JSON.parse(init.body);
  appendFileSync(process.env.FIXTURE_LOG, "rpc:" + method + "\\n");
  const result = await rpc[method](...params).send({ abortSignal: init.signal });
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }, (_, value) =>
    typeof value === "bigint" ? JSON.rawJSON(String(value)) : value));
};
`);
  return { preload, wallets };
}

export async function checkDevelopmentReads({ browser, origin, token, wrongAppToken, wallets, readLog }) {
  for (const width of [1440, 390, 320]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 } });
    try {
      await ctx.addCookies([{ name: "privy-token", value: token, url: origin, httpOnly: true }]);
      await ctx.addInitScript(value => sessionStorage.setItem("debro-market-test-token", value), token);
      await ctx.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
      await ctx.route(origin + "/__fixture/logout", route => route.fulfill({ status: 204, headers: {
        "set-cookie": "privy-token=; Max-Age=0; Path=/; HttpOnly",
      } }));
      const association = await ctx.request.get(`${origin}/api/portfolio?view=association`);
      assert.equal(association.status(), 200);
      assert.deepEqual((await association.json()).associatedWallets, wallets);
      const wrongApp = await ctx.request.get(`${origin}/api/portfolio?wallet=${wallets[0]}`, {
        headers: { Authorization: `Bearer ${wrongAppToken}` },
      });
      assert.equal(wrongApp.status(), 401);
      assert.equal((await ctx.request.get(`${origin}/api/trading/quote`)).status(), 503);
      const page = await ctx.newPage();
      page.setDefaultTimeout(12_000);
      const requestPaths = [];
      page.on("request", request => requestPaths.push(new URL(request.url()).pathname));
      const offset = readLog().length;
      await page.goto(origin + "/portfolio");
      await page.getByText("Mainnet · Read only", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Account" }).click();
      const picker = page.getByLabel("Selected wallet");
      await picker.waitFor();
      assert.equal(await picker.inputValue(), "");
      assert.equal(readLog().slice(offset).filter(line => line.startsWith("rpc:")).length, 0);
      const menu = page.locator("#account-options");
      assert.equal(await menu.getByRole("button", { name: "Deposit funds", exact: true }).isDisabled(), true);
      assert.equal(await menu.getByRole("button", { name: "Transfer funds", exact: true }).isDisabled(), true);

      const read = async wallet => {
        const response = page.waitForResponse(response => response.url() === `${origin}/api/portfolio?wallet=${wallet}`);
        await picker.selectOption(wallet);
        const result = await response;
        assert.equal(result.status(), 200);
        const body = await result.json();
        assert.equal(body.cluster, "mainnet");
        assert.deepEqual(body.walletBalances.map(item => item.address), [wallet]);
        return body;
      };
      assert.equal((await read(wallets[0])).solLamports, "9007199254740993");
      assert.equal((await read(wallets[1])).solLamports, "24");
      assert.ok(readLog().slice(offset).includes("rpc:getGenesisHash"));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.ok(!requestPaths.some(path => path.startsWith("/api/trading/") || path === "/api/assets/catalog"));

      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForURL("**/login");
      assert.equal((await ctx.request.get(`${origin}/api/portfolio?wallet=${wallets[1]}`)).status(), 401);
      console.log(JSON.stringify({ width, selectedWalletReads: 2, tradingRequests: 0, logout: "unauthorized" }));
    } finally {
      await ctx.close();
    }
  }
}
