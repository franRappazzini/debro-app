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

test("coordinates a sliding window across callers and reserves headroom for essential work", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const a = createJupiterCoordinator(store, 3);
  const b = createJupiterCoordinator(store, 3);
  assert.notEqual(await b.acquire("optional", true, signal), null);
  assert.equal(await a.acquire("a", false, signal), null);
  clock += 150;
  assert.equal(await b.acquire("b", false, signal), null);
  clock += 150;
  assert.notEqual(await a.acquire("c", false, signal), null);
  await a.release("a");
  await b.release("b");
  clock = epoch + 20_000;
  assert.equal(await a.acquire("c", false, signal), null);
  await a.release("c");
  clock = epoch + 59_900;
  assert.deepEqual(await b.acquire("d", false, signal), { retryAt: epoch + 60_000 });
  clock = epoch + 60_000;
  assert.equal(await b.acquire("d", false, signal), null);
  await b.release("d", 200, new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset(62_000) }));
  clock = epoch + 60_150;
  assert.deepEqual(await a.acquire("e", false, signal), { retryAt: epoch + 62_000 });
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
