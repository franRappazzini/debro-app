import assert from "node:assert/strict";
import test from "node:test";
import { createJupiterCoordinator, localJupiterQuota, readJupiterRateHeaders } from "../lib/transactions/jupiter-request-coordinator.mts";
import { createJupiterQuoteTransport } from "../lib/transactions/jupiter-quote-transport.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";

const epoch = 1_796_300_000_000;
const signal = new AbortController().signal;
const request = { inputMint: walletNetworks.mainnet.usdcMint, outputMint: walletNetworks.devnet.usdcMint, inputAtoms: "1000000" };
const reset = (ms: number) => String((epoch + ms) / 1000);

test("uses absolute reset timestamps, signed remaining and applicable Retry-After formats", () => {
  const headers = new Headers({
    "x-ratelimit-current": "62", "x-ratelimit-remaining": "-2", "x-ratelimit-reset": reset(2000),
    "retry-after": new Date(epoch + 3000).toUTCString(),
  });
  assert.deepEqual(readJupiterRateHeaders(headers, epoch, 429),
    { current: 62, remaining: -2, resetAt: epoch + 2000, retryAt: epoch + 3000 });
  assert.equal(readJupiterRateHeaders(headers, epoch, 200).retryAt, null);
  headers.set("retry-after", "3");
  assert.deepEqual(readJupiterRateHeaders(headers, epoch, 503),
    { current: null, remaining: null, resetAt: null, retryAt: epoch + 3000 });
  assert.deepEqual(readJupiterRateHeaders(new Headers(), epoch, 200),
    { current: null, remaining: null, resetAt: null, retryAt: null });
  headers.set("x-ratelimit-current", "-1");
  headers.set("x-ratelimit-remaining", "1, 2");
  headers.set("x-ratelimit-reset", "60");
  headers.set("retry-after", "8.5");
  assert.deepEqual(readJupiterRateHeaders(headers, epoch, 429),
    { current: null, remaining: null, resetAt: null, retryAt: null });
});

test("shared sliding window admits available slots and honors provider exhaustion", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const a = createJupiterCoordinator(store, 3);
  const b = createJupiterCoordinator(store, 3);
  const results = await Promise.all([a.acquire("a", false, signal), b.acquire("b", false, signal),
    a.acquire("c", false, signal), b.acquire("d", false, signal)]);
  assert.equal(results.filter(result => result === null).length, 3);
  assert.deepEqual(results[3], { retryAt: epoch + 60_000 });
  await a.release("a", 429, new Headers({ "retry-after": "30" }));
  assert.deepEqual(await b.acquire("e", false, signal), { retryAt: epoch + 60_000 });
  clock += 60_000;
  assert.equal(await b.acquire("e", false, signal), null);
});

test("shared indicative traffic leaves capacity for an executable order", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const first = createJupiterCoordinator(store, 5);
  const second = createJupiterCoordinator(store, 5);
  for (let i = 0; i < 4; i++) {
    assert.equal(await first.acquire(`quote-${i}`, true, signal), null);
    clock += 12_000;
  }
  assert.deepEqual(await second.acquire("quote-overflow", true, signal), { retryAt: epoch + 60_000 });
  assert.equal(await second.acquire("review", false, signal), null);
  assert.deepEqual(await first.acquire("review-overflow", false, signal), { retryAt: epoch + 60_000 });
});

test("provider-advertised limit does not impose spacing between available slots", async () => {
  let clock = epoch;
  const coordinator = createJupiterCoordinator(localJupiterQuota(() => clock), 30);
  assert.equal(await coordinator.acquire("first", false, signal), null);
  await coordinator.release("first", 200, new Headers({ "x-ratelimit-remaining": "7", "x-ratelimit-current": "3", "x-ratelimit-reset": reset(60_000) }));
  clock += 1000;
  assert.equal(await coordinator.acquire("second", false, signal), null);
});

test("provider reset admits only one slot when other clients share the bucket", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const a = createJupiterCoordinator(store, 30);
  const b = createJupiterCoordinator(store, 30);
  assert.equal(await a.acquire("first", false, signal), null);
  await a.release("first", 200, new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-current": "10", "x-ratelimit-reset": reset(2000) }));
  clock += 2000;
  const admitted = await Promise.all([a.acquire("next", false, signal), b.acquire("extra", false, signal)]);
  assert.equal(admitted.filter(result => result === null).length, 1);
  assert.notEqual(admitted[1], null);
  clock += 120_000;
  const state = await store(value => value.observed);
  assert.equal(state?.limit, 10);
});

test("retries a recoverable 429 at reset and stops on long or exhausted budgets", async () => {
  for (const [resetMs, succeed] of [[2000, true], [30_000, false], [2000, false]] as const) {
    let clock = epoch;
    const sent: number[] = [];
    let calls = 0;
    const transport = createJupiterQuoteTransport({
      apiKey: () => "test-key", now: () => clock, jitter: () => 0,
      coordinator: createJupiterCoordinator(localJupiterQuota(() => clock), 60),
      delay: async ms => { clock += ms; },
      fetcher: async () => {
        sent.push(clock);
        if (++calls > 1 && succeed) return Response.json({ fixture: true });
        return new Response(null, { status: 429, headers: { "x-ratelimit-reset": reset(resetMs) } });
      },
    });
    const result = await transport(request);
    assert.equal(result.kind, "rate-limited");
    assert.deepEqual(sent, [epoch]);
    if (result.kind === "rate-limited") assert.ok(result.retryAt! >= epoch + resetMs);
  }
});

test("missing headers use bounded backoff and transient GET failures can recover", async () => {
  let clock = epoch;
  for (const status of [429, 503, "network", 403] as const) {
    let calls = 0;
    const transport = createJupiterQuoteTransport({
      apiKey: () => "test-key", now: () => clock, jitter: () => 0,
      coordinator: createJupiterCoordinator(localJupiterQuota(() => clock), 60),
      delay: async ms => { clock += ms; },
      fetcher: async () => {
        if (++calls === 2) return Response.json({});
        if (status === "network") throw new Error("fixture network loss");
        return new Response(null, { status });
      },
    });
    const before = clock;
    const result = await transport(request);
    assert.equal(calls, status === 403 || status === 429 ? 1 : 2);
    assert.equal(result.kind, status === 403 ? "provider-failure" : status === 429 ? "rate-limited" : "response");
    if (status === 429) assert.equal(clock - before, 1000);
  }
});

test("a shared-store coordination failure is not reported as rate limiting", async () => {
  const calls: string[] = [];
  const transport = createJupiterQuoteTransport({
    apiKey: () => "test-key", jitter: () => 0,
    coordinator: {
      acquire: async () => { throw new Error("db-coordination-unavailable"); },
      release: async () => null,
    },
    fetcher: async url => { calls.push(String(url)); return Response.json({ fixture: true }); },
  });
  const result = await transport(request);
  assert.equal(result.kind, "provider-failure");
  assert.notEqual(result.kind, "rate-limited");
  assert.deepEqual(calls, []);
});

test("equivalent concurrent quotes share a request and cancel independently", async () => {
  let finish!: (value: Response) => void;
  let calls = 0;
  const transport = createJupiterQuoteTransport({
    apiKey: () => "test-key",
    fetcher: () => { calls++; return new Promise(resolve => { finish = resolve; }); },
  });
  const superseded = new AbortController();
  const first = transport(request, superseded.signal);
  const second = transport(request);
  await Promise.resolve();
  superseded.abort();
  assert.equal((await first).kind, "timeout");
  finish(Response.json({ fixture: true }));
  assert.equal((await second).kind, "response");
  assert.equal(calls, 1);
});
