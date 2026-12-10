import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { clearPrivateQueries } from "../lib/data/queries.mts";
import { walletPnlBaseKey, walletPnlOptions } from "../lib/data/wallet-pnl.mts";

test("wallet P&L cache is scoped by wallet and session and cleared with private queries", () => {
  const client = new QueryClient();
  const first = walletPnlOptions("wallet-a", "scope-a").queryKey;
  assert.notDeepEqual(first, walletPnlOptions("wallet-b", "scope-a").queryKey);
  assert.notDeepEqual(first, walletPnlOptions("wallet-a", "scope-b").queryKey);
  assert.deepEqual(walletPnlBaseKey("wallet-a"), ["private", "wallet-pnl", "wallet-a"]);
  const options = walletPnlOptions("wallet-a", "scope-a");
  assert.equal(options.staleTime, 300_000);
  assert.equal(options.refetchInterval, undefined);
  assert.equal(options.refetchOnWindowFocus, false);
  client.setQueryData(first, { retrievedAt: 1, complete: true, tokens: [] });
  clearPrivateQueries(client);
  assert.equal(client.getQueryData(first), undefined);
});
