import assert from "node:assert/strict";
import test from "node:test";
import { sessionCacheScope, type Identity } from "../lib/auth/identity.mts";
import { RateLimited } from "../lib/market-data/coingecko/client.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { createWalletPnlHandler } from "../lib/portfolio/pnl-api.mts";
import type { WalletPnlSnapshot, WalletPnlToken } from "../lib/portfolio/coingecko-pnl.mts";

const wallet = "11111111111111111111111111111111";
const otherWallet = "SysvarRent111111111111111111111111111111111";
const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const asset = verifiedAssets[0];
const owner: Identity = { userId: "owner", sessionId: "current", expiresAt: 200 };
const other: Identity = { ...owner, userId: "other" };

function token(overrides: Partial<WalletPnlToken> = {}): WalletPnlToken {
  return { network: "solana", mint: asset.mint, decimals: asset.decimals,
    realizedPnlUsd: "-0.25", unrealizedPnlUsd: "0.5", averageBuyPriceUsd: "100", averageSellPriceUsd: "110",
    totalBuyCount: 2, totalSellCount: 1, totalBuyTokenAmount: "1.5", totalSellTokenAmount: "0.5",
    totalBuyUsd: "150", totalSellUsd: "55", ...overrides };
}
const snapshot = (tokens: WalletPnlToken[]): WalletPnlSnapshot => ({ wallet, retrievedAt: 5, tokens });

test("P&L authorizes the exact selected wallet and session before reading", async () => {
  let now = 100_000, enabled = true, allowed = true, error: unknown = null, expireOnRead = false;
  const reads: string[] = [];
  const handle = createWalletPnlHandler({
    enabled: () => enabled, now: () => now, allow: () => allowed,
    verify: async value => value === "owner" ? owner : value === "other" ? other : null,
    runtime: async () => ({ resolveWallets: async userId => userId === owner.userId ? [wallet] : [otherWallet] }),
    read: async address => {
      reads.push(address);
      if (expireOnRead) now = 200_000;
      if (error) throw error;
      return snapshot([token(), token({ mint: usdc, decimals: 6 })]);
    },
  });
  const read = (tokenValue: string | undefined, params = `wallet=${wallet}`, identity: Identity = owner, headers: Record<string, string> = {}) =>
    handle(new Request(`http://fixture/api/portfolio/pnl?${params}`, {
      headers: { "X-DeBro-Session-Scope": sessionCacheScope(identity), ...headers },
    }), tokenValue);

  enabled = false;
  assert.equal((await read("owner")).status, 404);
  enabled = true;
  assert.equal((await read(undefined)).status, 401);
  assert.equal((await read("owner", "wallet=invalid")).status, 400);
  assert.equal((await read("owner", `wallet=${wallet}&asset=aaplx`)).status, 400);
  assert.equal((await read("owner", `wallet=${wallet}&wallet=${wallet}`)).status, 400);
  assert.equal((await read("owner", `wallet=${wallet}`, owner, { "X-DeBro-Session-Scope": "" })).status, 401);
  assert.equal((await read("other", `wallet=${wallet}`, other)).status, 409);
  assert.equal((await read("owner", `wallet=${otherWallet}`)).status, 409);
  assert.deepEqual(reads, []);
  now = 200_000;
  assert.equal((await read("owner")).status, 401);
  now = 100_000;
  allowed = false;
  const limited = await read("owner");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  allowed = true;

  const result = await read("owner");
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control") ?? "", /private, no-store/u);
  const body = await result.json();
  assert.equal(body.complete, true);
  assert.equal(body.retrievedAt, 5);
  assert.deepEqual(body.tokens.map((item: WalletPnlToken) => item.mint), [asset.mint]);
  assert.deepEqual(Object.keys(body).sort(), ["complete", "retrievedAt", "tokens"]);
  assert.deepEqual(reads, [wallet]);

  expireOnRead = true;
  assert.equal((await read("owner")).status, 401);
  expireOnRead = false;
  now = 100_000;

  error = new RateLimited("7");
  const retry = await read("owner");
  assert.equal(retry.status, 429);
  assert.equal(retry.headers.get("retry-after"), "7");
  error = new Error("secret provider detail");
  const failed = await read("owner");
  assert.equal(failed.status, 503);
  assert.doesNotMatch(JSON.stringify(await failed.json()), /secret|provider detail/u);
});

test("a mint whose precision differs from the verified asset is excluded and marks coverage incomplete", async () => {
  const handle = createWalletPnlHandler({
    enabled: () => true, now: () => 100_000, verify: async () => owner,
    runtime: async () => ({ resolveWallets: async () => [wallet] }),
    read: async () => snapshot([token({ decimals: asset.decimals + 1 })]),
  });
  const result = await handle(new Request(`http://fixture/api/portfolio/pnl?wallet=${wallet}`, {
    headers: { "X-DeBro-Session-Scope": sessionCacheScope(owner) },
  }), "owner");
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { retrievedAt: 5, complete: false, tokens: [] });
});

test("a wallet switch reads only the newly associated wallet", async () => {
  const reads: string[] = [];
  const handle = createWalletPnlHandler({
    enabled: () => true, now: () => 100_000, verify: async () => other,
    runtime: async () => ({ resolveWallets: async () => [otherWallet] }),
    read: async address => { reads.push(address); return { ...snapshot([]), wallet: address }; },
  });
  const result = await handle(new Request(`http://fixture/api/portfolio/pnl?wallet=${otherWallet}`, {
    headers: { "X-DeBro-Session-Scope": sessionCacheScope(other) },
  }), "other");
  assert.equal(result.status, 200);
  assert.deepEqual(reads, [otherWallet]);
});
