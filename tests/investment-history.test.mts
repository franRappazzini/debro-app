import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { sessionCacheScope } from "../lib/auth/identity.mts";
import { investmentHistoryOptions } from "../lib/data/investment-history.mts";
import { clearPrivateQueries } from "../lib/data/queries.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { createInvestmentHistoryHandler } from "../lib/transactions/investment-history-http.mts";
import { parseHistoryCursor } from "../lib/transactions/investment-history.mts";

const wallet = "11111111111111111111111111111111";
const otherWallet = "SysvarRent111111111111111111111111111111111";
const owner = { userId: "owner", sessionId: "current", expiresAt: 200 };
const other = { ...owner, userId: "other" };
const newer = { ...owner, sessionId: "newer" };

test("history authorizes each selected wallet and request session before reading", async () => {
  let now = 100_000, enabled = true;
  let expireOnRead = false;
  let associationUnavailable = false;
  const loaded: unknown[] = [];
  const handle = createInvestmentHistoryHandler({
    enabled: () => enabled, now: () => now,
    verify: async token => token === "owner" ? owner : token === "other" ? other : token === "newer" ? newer : null,
    runtime: async () => ({
      resolveWallets: async userId => {
        if (associationUnavailable) throw new Error("provider");
        return userId === owner.userId ? [wallet] : [otherWallet];
      },
      storage: { investmentHistory: async (...args) => {
        loaded.push(args);
        if (expireOnRead) now = 200_000;
        return { network: "mainnet", trades: [], nextCursor: null };
      } },
    }),
  });
  const read = (token: string | undefined, params: string, identity = owner) =>
    handle(new Request(`http://fixture/api/trading/investment-history?${params}`, {
      headers: { "X-DeBro-Session-Scope": sessionCacheScope(identity) },
    }), token);
  const query = `wallet=${wallet}`;
  assert.equal((await read(undefined, query)).status, 401);
  assert.equal((await read("owner", "wallet=invalid")).status, 400);
  assert.equal((await read("owner", query + "&asset=unknown")).status, 400);
  assert.equal((await read("owner", query + "&before=garbage")).status, 400);
  assert.equal((await read("newer", query)).status, 401);
  assert.equal((await read("other", query)).status, 401);
  assert.equal((await read("other", query, other)).status, 409);
  assert.equal((await read("owner", `wallet=${otherWallet}`)).status, 409);
  associationUnavailable = true;
  assert.equal((await read("owner", query)).status, 503);
  associationUnavailable = false;
  assert.deepEqual(loaded, []);
  const asset = verifiedAssets[0];
  const cursor = "200.00000000-0000-0000-0000-000000000001";
  const result = await read("newer", `${query}&asset=${asset.assetId}&before=${cursor}`, newer);
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control") ?? "", /private, no-store/u);
  assert.deepEqual(loaded, [[{ userId: owner.userId, wallet }, asset.mint, parseHistoryCursor(cursor)]]);
  assert.deepEqual(await result.json(), { network: "mainnet", trades: [], nextCursor: null });
  expireOnRead = true;
  assert.equal((await read("owner", query)).status, 401);
  enabled = false;
  assert.equal((await read("owner", query)).status, 404);
});

test("wallet, asset, cursor and session changes select distinct history queries and logout cancels a pending response", async t => {
  const client = new QueryClient();
  t.after(() => clearPrivateQueries(client));
  const scope = sessionCacheScope(owner);
  const initial = investmentHistoryOptions(wallet, scope, undefined, null);
  for (const options of [
    investmentHistoryOptions(otherWallet, scope, undefined, null),
    investmentHistoryOptions(wallet, scope, verifiedAssets[0].assetId, null),
    investmentHistoryOptions(wallet, scope, undefined, "200.00000000-0000-0000-0000-000000000001"),
    investmentHistoryOptions(wallet, sessionCacheScope(newer), undefined, null),
  ]) assert.notDeepEqual(initial.queryKey, options.queryKey);

  let finish!: (response: Response) => void;
  let signal: AbortSignal | null | undefined;
  t.mock.method(globalThis, "fetch", (url: RequestInfo | URL, options: RequestInit) => {
    assert.match(String(url), /investment-history\?wallet=/u);
    assert.equal(new Headers(options.headers).get("X-DeBro-Session-Scope"), scope);
    signal = options.signal;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  const pending = client.fetchQuery(initial);
  const cancelled = assert.rejects(pending, { name: "Error", message: "CancelledError" });
  clearPrivateQueries(client);
  assert.equal(signal?.aborted, true);
  finish(Response.json({ network: "mainnet", trades: [], nextCursor: null }));
  await cancelled;
  assert.equal(client.getQueryData(initial.queryKey), undefined);
});
