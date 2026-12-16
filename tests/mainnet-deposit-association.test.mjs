import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { sessionCacheScope } from "../lib/auth/identity.mts";
import { privateHeaders } from "../lib/portfolio/api.mts";
import * as developmentMainnet from "../lib/portfolio/development-mainnet.mts";

const route = ts.transpileModule(readFileSync(new URL("../app/api/portfolio/route.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

async function associationRequest({ protectedAccess = true, withdraw = true, mainnet = true, token = "valid",
  authorization, expiresDuringLookup = false } = {}) {
  const compiled = { exports: {} };
  const identity = { userId: "fixture-user", sessionId: "fixture-session", expiresAt: 2 };
  let now = 1000;
  const lookups = [];
  const config = mainnet ? { network: "mainnet", appId: "mainnet-privy", appSecret: "fixture-secret" } : null;
  vm.runInNewContext(route, { exports: compiled.exports, module: compiled, Date: { now: () => now },
    process: { env: { NEXT_PUBLIC_PRIVY_APP_ID: "devnet-privy", DEBRO_CANARY_AUDIT_ACCESS: protectedAccess ? "protected-owner-only" : "",
      DEBRO_CANARY_WITHDRAW_ENABLED: withdraw ? "true" : "false" } },
    require: id => {
      if (id === "next/server") return { NextResponse: Response, connection: async () => {} };
      if (id.includes("mainnet-canary")) return { readCanaryConfiguration: () => config };
      if (id.includes("canary-runtime")) return { getCanaryRuntime: () => { throw Error("Trading and portfolio are unavailable"); } };
      if (id.includes("auth/server")) return { authenticationConfigured: () => true,
        verifyIdentity: async value => value === "valid" ? identity : null };
      if (id.includes("auth/identity")) return { sessionCacheScope };
      if (id.includes("xstocks/server")) return {};
      if (id.includes("portfolio/holdings")) return { createPortfolioReader: () => {} };
      if (id.includes("portfolio/wallets")) return { createWalletResolver: ({ appId }) => async userId => {
        lookups.push([appId, userId]);
        if (expiresDuringLookup) now = 2000;
        return ["fixture-wallet"];
      } };
      if (id.includes("portfolio/api")) return { createPortfolioHandler: () => {}, createAssociatedPortfolioLoader: () => {},
        createRequestLimit: () => () => true, privateHeaders };
      if (id === "@/lib/portfolio/development-mainnet.mts") return developmentMainnet;
      if (id === "@/lib/portfolio/development-portfolio.mts") return { createDevelopmentPortfolioHandler: () => {
        throw Error("Development portfolio cannot serve the canary");
      } };
      throw Error(id);
    },
  });
  const response = await compiled.exports.GET({
    cookies: { get: () => ({ value: token }) },
    headers: new Headers(authorization ? { authorization } : {}),
    nextUrl: new URL("https://example.test/api/portfolio?view=association"),
  });
  return { response, body: await response.json(), lookups, identity };
}

test("protected Mainnet association is scoped to the verified Privy session and independent of portfolio availability", async () => {
  const { response, body, lookups, identity } = await associationRequest();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/u);
  assert.deepEqual(lookups, [["mainnet-privy", identity.userId]]);
  assert.deepEqual(body, { associatedWallets: ["fixture-wallet"], associationVerifiedAt: 1000,
    sessionScope: sessionCacheScope(identity), expiresAt: 2, network: "mainnet", mainnetFunding: true, mainnetWithdraw: true });
});

test("association route advertises funding only with the protection attestation and transfers only with the flag", async () => {
  const unprotected = await associationRequest({ protectedAccess: false });
  assert.equal(unprotected.body.mainnetFunding, false);
  assert.equal(unprotected.body.mainnetWithdraw, true);
  assert.equal((await associationRequest({ withdraw: false })).body.mainnetWithdraw, false);
  const devnet = await associationRequest({ mainnet: false });
  assert.deepEqual(devnet.body, { associatedWallets: ["fixture-wallet"], associationVerifiedAt: 1000 });
  assert.deepEqual(devnet.lookups, [["devnet-privy", "fixture-user"]]);
});

test("invalid credentials and expiry during the Privy lookup cannot return a destination", async () => {
  for (const options of [{ token: "invalid" }, { authorization: "Bearer different-session" }, { expiresDuringLookup: true }]) {
    const { response, body } = await associationRequest(options);
    assert.equal(response.status, 401);
    assert.deepEqual(body, { error: "unauthorized" });
  }
});
