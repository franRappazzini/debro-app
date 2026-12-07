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

test("admits concurrent work up to capacity without pacing and honors provider exhaustion", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const a = createJupiterCoordinator(store, 3);
  const b = createJupiterCoordinator(store, 3);
  assert.equal(await b.acquire("optional", true, signal), null);
  assert.equal(await a.acquire("a", false, signal), null);
  assert.equal(await b.acquire("b", false, signal), null);
  assert.deepEqual(await a.acquire("c", false, signal), { retryAt: epoch + 60_000 });
  await b.release("optional");
  await a.release("a");
  await b.release("b");
  clock = epoch + 60_000;
  assert.equal(await b.acquire("d", false, signal), null);
  await b.release("d", 200, new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset(62_000) }));
  assert.deepEqual(await a.acquire("e", false, signal), { retryAt: epoch + 62_000 });
  clock = epoch + 62_000;
  assert.equal(await a.acquire("e", false, signal), null);
  assert.equal(await b.acquire("f", false, signal), null);
});

test("shared indicative traffic leaves capacity for an executable order", async () => {
  const store = localJupiterQuota(() => epoch);
  const first = createJupiterCoordinator(store, 5);
  const second = createJupiterCoordinator(store, 5);
  for (let i = 0; i < 4; i++) assert.equal(await first.acquire(`quote-${i}`, true, signal), null);
  assert.deepEqual(await second.acquire("quote-overflow", true, signal), { retryAt: epoch + 60_000 });
  assert.equal(await second.acquire("review", false, signal), null);
  assert.deepEqual(await first.acquire("review-overflow", false, signal), { retryAt: epoch + 60_000 });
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
