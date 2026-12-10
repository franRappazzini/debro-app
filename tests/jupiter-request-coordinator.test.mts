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

test("admits work up to capacity with sliding-window pacing and honors provider exhaustion", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const pace = 20_000;
  const a = createJupiterCoordinator(store, 3);
  const b = createJupiterCoordinator(store, 3);
  assert.equal(await b.acquire("optional", true, signal), null);
  assert.deepEqual(await a.acquire("a", false, signal), { retryAt: epoch + pace });
  await a.release("optional");
  clock = epoch + pace;
  assert.equal(await a.acquire("a", false, signal), null);
  assert.deepEqual(await b.acquire("b", false, signal), { retryAt: epoch + 2 * pace });
  clock = epoch + 2 * pace;
  assert.equal(await b.acquire("b", false, signal), null);
  // The rolling window still holds all three admissions.
  assert.deepEqual(await a.acquire("c", false, signal), { retryAt: epoch + 60_000 });
  await a.release("a");
  await b.release("b");
  clock = epoch + 60_000;
  assert.equal(await b.acquire("d", false, signal), null);
  await b.release("d", 200, new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset(62_000) }));
  // Pacing of the last admission outlasts the provider slot at 62s.
  assert.deepEqual(await a.acquire("e", false, signal), { retryAt: epoch + 80_000 });
  clock = epoch + 80_000;
  assert.equal(await a.acquire("e", false, signal), null);
  // One admission just happened, so the next waits for the paced interval.
  assert.deepEqual(await b.acquire("f", false, signal), { retryAt: epoch + 80_000 + pace });
});

test("concurrent admissions across instances are spaced instead of bursting", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const instances = Array.from({ length: 6 }, () => createJupiterCoordinator(store, 20));
  // Requests arrive together, but each one is admitted at a distinct paced
  // slot as the clock advances instead of all being sent in the same second.
  assert.equal(await instances[0].acquire("request-0", false, signal), null);
  for (const [i, instance] of instances.entries()) {
    // At the same instant the shared window refuses every further request.
    assert.deepEqual(await instance.acquire(`request-${i}`, true, signal), { retryAt: clock + 3_000 });
    clock += 3_000;
    assert.equal(await instance.acquire(`request-${i}`, false, signal), null);
  }
  const stored = await store(state => state.started);
  assert.equal(stored.length, 7);
  for (let i = 1; i < stored.length; i++) assert.ok(stored[i] - stored[i - 1] >= 3_000, JSON.stringify(stored));
});

test("local admission deferral is distinct from an upstream 429", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const coordinator = createJupiterCoordinator(store, 10);
  assert.equal(await coordinator.acquire("first", false, signal), null);
  const deferred = await coordinator.acquire("second", false, signal);
  assert.deepEqual(deferred, { retryAt: epoch + 6_000 });
  await coordinator.release("first", 429, new Headers({ "retry-after": "30" }));
  assert.deepEqual(await coordinator.acquire("third", false, signal), { retryAt: epoch + 30_000 });
  // Provider cooldown, not the local window, is what remains after the reset.
  clock = epoch + 30_000;
  assert.equal(await coordinator.acquire("third", false, signal), null);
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

test("a provider-advertised organisation limit below configuration tightens pacing", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  // Local allowance is higher than the real plan; headers report 10 per minute.
  const coordinator = createJupiterCoordinator(store, 30);
  assert.equal(await coordinator.acquire("first", false, signal), null);
  await coordinator.release("first", 200, new Headers({ "x-ratelimit-remaining": "7", "x-ratelimit-current": "3", "x-ratelimit-reset": reset(60_000) }));
  clock = epoch + 1_000;
  // 10 RPM implies one request every 6s, not every 2s.
  assert.deepEqual(await coordinator.acquire("second", false, signal), { retryAt: epoch + 6_000 });
  clock = epoch + 6_000;
  assert.equal(await coordinator.acquire("second", false, signal), null);
  // The observation is not carried beyond its advertised window.
  clock = epoch + 61_000;
  assert.equal(await coordinator.acquire("third", false, signal), null);
  clock = epoch + 63_000;
  assert.equal(await coordinator.acquire("fourth", false, signal), null);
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
    assert.equal(result.kind, succeed ? "response" : "rate-limited");
    assert.deepEqual(sent, resetMs > 2200 ? [epoch] : [epoch, epoch + resetMs]);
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
    assert.equal(calls, status === 403 ? 1 : 2);
    assert.equal(result.kind, status === 403 ? "provider-failure" : "response");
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
