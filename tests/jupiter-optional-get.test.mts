import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createJupiterOptionalGet } from "../lib/market-data/jupiter-optional-get.mts";
import { createJupiterCoordinator, localJupiterQuota } from "../lib/transactions/jupiter-request-coordinator.mts";

const url = new URL("https://api.jup.ag/price/v3?ids=demo");
const headers = { "x-api-key": "fixture-key" };
const neverAbort = new AbortController().signal;
const parse = (response: Response): Promise<unknown> => response.json();

test("an upstream 429 coordinates the later Retry-After/reset deadline and never retries", async () => {
  const now = () => 1000;
  const store = localJupiterQuota(now);
  const first = createJupiterCoordinator(store, 10);
  const second = createJupiterCoordinator(store, 10);
  let calls = 0;
  const get = createJupiterOptionalGet({ coordinator: first, now, fetcher: async () => {
    calls++;
    return new Response(null, { status: 429, headers: { "retry-after": "3", "x-ratelimit-reset": "6" } });
  } });
  assert.deepEqual(await get(url, headers, neverAbort, parse), { kind: "unavailable", reason: "rate-limited", retryAt: 6000 });
  assert.deepEqual(await second.acquire("interactive", false, neverAbort), { retryAt: 6000 });
  assert.equal(calls, 1);
});

test("optional reads preserve the existing interactive reserve and honor any local deferral", async () => {
  const now = () => 1000;
  const coordinator = createJupiterCoordinator(localJupiterQuota(now), 5);
  let calls = 0;
  const get = createJupiterOptionalGet({
    coordinator, now,
    fetcher: async (_input, options) => {
      calls++;
      assert.equal(options?.method, "GET");
      assert.equal(options?.redirect, "error");
      assert.equal(new Headers(options?.headers).get("x-api-key"), "fixture-key");
      return Response.json({ valid: true });
    },
  });
  for (let request = 0; request < 4; request++) {
    assert.deepEqual(await get(url, headers, neverAbort, parse), { kind: "ok", value: { valid: true }, retrievedAt: 1000 });
  }
  assert.deepEqual(await get(url, headers, neverAbort, parse), { kind: "unavailable", reason: "rate-limited", retryAt: 61_000 });
  assert.equal(calls, 4);
  assert.equal(await coordinator.acquire("interactive", false, neverAbort), null);
});

test("coordination or release failure fails closed; malformed and unauthorized responses do not retry", async () => {
  const now = () => 1000;
  const coordinationError = async () => { throw new Error("sensitive diagnostic"); };
  const coordinator = createJupiterCoordinator(localJupiterQuota(now), 10);
  let calls = 0;
  const denied = createJupiterOptionalGet({
    coordinator: { ...coordinator, acquire: coordinationError }, now,
    fetcher: async () => { calls++; return Response.json({}); },
  });
  assert.deepEqual(await denied(url, headers, neverAbort, parse), { kind: "unavailable", reason: "coordination" });
  assert.equal(calls, 0);
  const unknownRelease = createJupiterOptionalGet({
    coordinator: { ...coordinator, release: coordinationError }, now,
    fetcher: async () => { calls++; return Response.json({}); },
  });
  assert.deepEqual(await unknownRelease(url, headers, neverAbort, parse), { kind: "unavailable", reason: "coordination" });
  assert.equal(calls, 1, "retrying a release does not repeat the GET");
  const deniedApi = createJupiterOptionalGet({
    coordinator, now, fetcher: async () => { calls++; return new Response("diagnostic", { status: 401 }); },
  });
  assert.deepEqual(await deniedApi(url, headers, neverAbort, parse), { kind: "unavailable", reason: "provider" });
  const malformed = createJupiterOptionalGet({
    coordinator, now, fetcher: async () => { calls++; return new Response("malformed"); },
  });
  assert.deepEqual(await malformed(url, headers, neverAbort, parse), { kind: "unavailable", reason: "malformed" });
  assert.equal(calls, 3);
});

test("only one transient retry is admitted and it must leave time in the original request budget", async () => {
  let clock = 1000;
  let calls = 0;
  const now = () => clock;
  const coordinator = createJupiterCoordinator(localJupiterQuota(now), 20);
  const get = createJupiterOptionalGet({
    coordinator, now, jitter: () => 5,
    delay: async ms => { clock += ms; },
    fetcher: async () => {
      calls++;
      return new Response(null, { status: 503, headers: { "retry-after": "1" } });
    },
  });
  assert.deepEqual(await get(url, headers, neverAbort, parse), { kind: "unavailable", reason: "provider", retryAt: 3005 });
  assert.equal(calls, 2);

  const late = createJupiterOptionalGet({
    coordinator, now, jitter: () => 5,
    delay: async () => { assert.fail("backoff exceeds the original deadline"); },
    fetcher: async () => {
      calls++;
      return new Response(null, { status: 503, headers: { "retry-after": "10" } });
    },
  });
  clock = 61_000;
  assert.deepEqual(await late(url, headers, neverAbort, parse), { kind: "unavailable", reason: "provider", retryAt: 71_005 });
  assert.equal(calls, 3);
});

test("caller abort returns promptly and a late admission cannot start provider traffic", async () => {
  const now = () => 1000;
  const real = createJupiterCoordinator(localJupiterQuota(now), 5);
  const pending = Promise.withResolvers<null>();
  const released = Promise.withResolvers<void>();
  const get = createJupiterOptionalGet({
    coordinator: {
      acquire: () => pending.promise,
      release: async (_id, _status, _headers, _at, dispatched) => {
        assert.equal(dispatched, false);
        released.resolve();
        return null;
      },
    },
    now, fetcher: async () => { assert.fail("aborted call contacted provider"); },
  });
  const caller = new AbortController();
  const result = get(url, headers, caller.signal, parse);
  caller.abort();
  assert.deepEqual(await result, { kind: "unavailable", reason: "aborted" });
  pending.resolve(null);
  await released.promise;

  const networkCaller = new AbortController();
  const network = createJupiterOptionalGet({
    coordinator: real, now,
    fetcher: async (_url, options) => {
      assert.ok(options?.signal);
      const signal = options.signal;
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      signal.throwIfAborted();
      throw new Error("unreachable");
    },
  });
  const response = network(url, headers, networkCaller.signal, parse);
  await setImmediate();
  networkCaller.abort();
  assert.deepEqual(await response, { kind: "unavailable", reason: "aborted" });
});

test("the optional transport accepts market endpoints only", async () => {
  const get = createJupiterOptionalGet({
    coordinator: createJupiterCoordinator(localJupiterQuota(), 5),
    fetcher: async () => { assert.fail("disallowed target contacted"); },
  });
  for (const target of ["https://api.jup.ag/swap/v2/order", "https://api.jup.ag/swap/v2/execute", "https://other.invalid/price/v3"]) {
    assert.deepEqual(await get(new URL(target), headers, neverAbort, parse), { kind: "unavailable", reason: "provider" });
  }
});

test("the original deadline bounds an unresponsive provider call", async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, 5000);
    return deadline.signal;
  });
  const started = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  let calls = 0;
  const get = createJupiterOptionalGet({
    coordinator: createJupiterCoordinator(localJupiterQuota(), 5),
    fetcher: async (_input, options) => {
      calls++;
      started.resolve();
      await new Promise(resolve => options?.signal?.addEventListener("abort", resolve, { once: true }));
      cancelled.resolve();
      throw new Error("fixture request cancelled");
    },
  });
  const request = get(url, headers, neverAbort, parse);
  await started.promise;
  deadline.abort();
  assert.deepEqual(await request, { kind: "unavailable", reason: "timeout" });
  await cancelled.promise;
  assert.equal(calls, 1);
});
