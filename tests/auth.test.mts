import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { createIdentityVerifier } from "../lib/auth/identity.mts";
import { brokerDestination, loginDestination } from "../lib/auth/navigation.mts";
import { privyConfig } from "../app/auth/config.mts";

const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const appId = "debro-offline-auth-test";
const verify = createIdentityVerifier({
  appId, appSecret: "synthetic-not-a-secret",
  jwtVerificationKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
});
const now = Math.floor(Date.now() / 1000);
function token(claims = {}, key = keys.privateKey) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "ES256", typ: "JWT" })}.${encode({
    aud: appId, iss: "privy.io", sub: "did:privy:synthetic-a", sid: "session-a", iat: now, exp: now + 300, ...claims,
  })}`;
  // Only creates synthetic test input. Verification is entirely the official SDK.
  return `${input}.${sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

test("official Node adapter verifies identity and rejects invalid/expired sessions", async () => {
  assert.deepEqual(await verify(token()), { userId: "did:privy:synthetic-a", sessionId: "session-a", expiresAt: now + 300 });
  for (const value of [undefined, "malformed", "x".repeat(16_385),
    token({ exp: now - 5 }), token({ aud: "another-app" }), token({ iss: "another-issuer" }),
    token({ nbf: now + 300 }), token({ sid: undefined }),
    token({}, generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey)]) {
    assert.equal(await verify(value), null);
  }
});

test("concurrent users and repeated requests do not share identity or session state", async () => {
  const values = [token(), token({ sub: "did:privy:synthetic-b", sid: "session-b" }), undefined, token()];
  const identities = await Promise.all(values.map(verify));
  assert.deepEqual(identities.map(value => value?.userId ?? null), ["did:privy:synthetic-a", "did:privy:synthetic-b", null, "did:privy:synthetic-a"]);
  assert.equal(identities[1]?.sessionId, "session-b");
});

test("recovery destinations reject external URLs, traversal and callback/token propagation", () => {
  for (const value of ["https://attacker.invalid", "//attacker.invalid", "/\\attacker.invalid", "//../login", "/%2fportfolio", ["/portfolio"], null]) {
    assert.equal(brokerDestination(value), "/");
  }
  assert.equal(brokerDestination("/portfolio"), "/portfolio");
  assert.equal(brokerDestination("/assets/brk.bx"), "/assets/brk.bx");
  assert.equal(brokerDestination("/assets/split_test"), "/assets/split_test");
  assert.equal(brokerDestination("/assets/apple"), "/assets/apple");
  assert.equal(brokerDestination("/discover?token=never-propagate"), "/discover");
  assert.equal(brokerDestination("/discover?q=aapl&category=stock&sort=type&direction=descending&page=2&token=never"), "/discover?q=aapl&category=stock&sort=type&direction=descending&page=2");
  assert.equal(brokerDestination("/discover?sort=change30d&direction=descending&metrics=change30d,cap"), "/discover?sort=change30d&direction=descending&metrics=change30d%2Ccap");
  assert.equal(brokerDestination("/discover?metrics=%3Cscript%3E&sort=unknown"), "/discover");
  assert.equal(brokerDestination("/design-preview"), "/");
  assert.equal(brokerDestination("/design-preview/discover"), "/discover");
  assert.equal(brokerDestination("/design-preview/portfolio"), "/portfolio");
  assert.equal(brokerDestination("/design-preview/assets/brk.bx"), "/assets/brk.bx");
  assert.equal(loginDestination("//attacker.invalid"), "/login?next=%2F");
});

test("recovery preserves valid encoded Discover text while rejecting malformed query encoding", () => {
  assert.equal(brokerDestination("/discover?q=AAPL%20Inc"), "/discover?q=AAPL+Inc");
  assert.equal(brokerDestination("/discover?q=BRK%2FB"), "/discover?q=BRK%2FB");
  assert.equal(brokerDestination("/discover?q=%25"), "/discover?q=%25");
  assert.equal(brokerDestination("/discover?q=AAPL%ZZ"), "/");
  assert.equal(brokerDestination("/discover?q=%2"), "/");
  assert.equal(brokerDestination("/discover?q=AAPL%20Inc&callback=oauth"), "/");
  assert.equal(brokerDestination("/discover?q=AAPL%20Inc&%6eext=%2Fportfolio"), "/");
  assert.equal(brokerDestination("/discover?q=AAPL%20Inc&token=never"), "/discover?q=AAPL+Inc");
  assert.equal(brokerDestination("/discover?q=value??%ZZ"), "/");
  assert.equal(brokerDestination("/discover?q=%00"), "/discover");
});

test("proxy and recovery share one Discover sanitizer and reject traversal before normalization", () => {
  const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  assert.match(proxy, /sanitizeDiscoverQuery/u);
  assert.doesNotMatch(proxy, /if \(key === "q"/u);

  for (const value of [
    "/../portfolio",
    "/./discover",
    "/assets/../portfolio",
    "/%2e%2e/portfolio",
    "/%2E%2E%2Fportfolio",
    "/%252e%252e%252fportfolio",
    "/discover/../portfolio",
    "/discover//portfolio",
  ]) {
    assert.equal(brokerDestination(value), "/", value);
  }
  assert.equal(brokerDestination("/discover?q=AAPL%20Inc"), "/discover?q=AAPL+Inc");
  assert.equal(brokerDestination("/assets/brk.bx"), "/assets/brk.bx");
});

test("client configuration restricts login methods and wallet chain", () => {
  assert.deepEqual(privyConfig.loginMethods, ["email", "google", "wallet"]);
  assert.equal(privyConfig.appearance.theme, "light");
  assert.equal(privyConfig.appearance.accentColor, "#141B3D");
  assert.deepEqual(privyConfig.appearance.walletList, [
    "phantom", "solflare", "backpack", "jupiter", "haha_wallet",
    "detected_solana_wallets", "wallet_connect",
  ]);
  assert.equal(privyConfig.appearance.walletChainType, "solana-only");
  assert.ok(privyConfig.appearance.walletList.includes("detected_solana_wallets"));
  assert.ok(privyConfig.appearance.walletList.includes("wallet_connect"));
  for (const ethereumEntry of ["metamask", "coinbase_wallet", "detected_ethereum_wallets", "wallet_connect_qr"]) {
    assert.ok(!(privyConfig.appearance.walletList as string[]).includes(ethereumEntry));
  }
  assert.equal(privyConfig.embeddedWallets.ethereum.createOnLogin, "off");
  assert.equal(privyConfig.embeddedWallets.solana.createOnLogin, "users-without-wallets");
  assert.equal(privyConfig.externalWallets.solana.chain, "solana:devnet");
});
