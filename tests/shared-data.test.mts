import assert from "node:assert/strict";
import test from "node:test";
import type { Catalog } from "../lib/xstocks/catalog.mts";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { catalogOptions, clearPrivateQueries, privateJson, SessionRejected } from "../lib/data/queries.mts";

const snapshot: Catalog = { assets: [], status: "fresh", fetchedAt: 1000, environment: "stage", cluster: "devnet" };

test("catalog observers and authentication prefetch share one in-flight request and warm cache", async () => {
  const client = new QueryClient();
  let requests = 0;
  const options = { ...catalogOptions, queryFn: async () => { requests++; return snapshot; } };
  await Promise.all([client.prefetchQuery(options), client.fetchQuery(options), client.fetchQuery(options)]);
  await client.fetchQuery(options);
  assert.equal(requests, 1);
  assert.equal(options.staleTime, 60_000); assert.equal(options.gcTime, 1_800_000);
  clearPrivateQueries(client);
});

test("background failure retains catalog content without a pending state", async () => {
  const client = new QueryClient();
  const options = { ...catalogOptions, queryFn: async () => snapshot };
  await client.fetchQuery(options);
  const observer = new QueryObserver(client, { ...options, queryFn: async () => { throw Error("offline"); } });
  const unsubscribe = observer.subscribe(() => {});
  await observer.refetch();
  assert.deepEqual(observer.getCurrentResult().data, snapshot);
  assert.equal(observer.getCurrentResult().isPending, false);
  unsubscribe(); clearPrivateQueries(client);
});

test("session disposal aborts requests and cannot be repopulated by their late result", async () => {
  const client = new QueryClient();
  let signal: AbortSignal | undefined;
  let finish!: (value: string) => void;
  const pending = client.fetchQuery({ queryKey: ["private", "positions"], queryFn: context => {
    signal = context.signal;
    return new Promise<string>(resolve => { finish = resolve; });
  } }).catch(() => null);
  clearPrivateQueries(client);
  assert.equal(signal?.aborted, true);
  finish("old-account"); await pending;
  assert.equal(client.getQueryCache().getAll().length, 0);
  const next = new QueryClient();
  assert.equal(next.getQueryData(["private", "positions"]), undefined);
  clearPrivateQueries(next);
});

test("authenticated requests consume cancellation and never browser-cache data; rejection is distinct", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, init) => {
      assert.equal(init?.cache, "no-store"); assert.equal(init?.credentials, "same-origin");
      assert.ok(init?.signal);
      return new Response(null, { status: 401 });
    };
    await assert.rejects(privateJson("/api/assets/catalog", new AbortController().signal), SessionRejected);
  } finally { globalThis.fetch = original; }
});
