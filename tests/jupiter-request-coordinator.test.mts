import assert from "node:assert/strict";
import test from "node:test";
import { createJupiterCoordinator, localJupiterQuota, readJupiterRateHeaders, type JupiterQuotaStore } from "../lib/transactions/jupiter-request-coordinator.mts";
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

test("shared sliding window admits ten and defers eleventh", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const a = createJupiterCoordinator(store, 10), b = createJupiterCoordinator(store, 10);
  for (let i = 0; i < 10; i++) assert.equal(await (i % 2 ? a : b).acquire(String(i), false, signal), null);
  assert.deepEqual(await a.acquire("eleventh", false, signal), { retryAt: epoch + 60_000 });
  for (let i = 0; i < 10; i++) await a.release(String(i));
  clock += 60_000;
  assert.equal(await b.acquire("next", false, signal), null);
});

test("provider reset allows one probe and a fresh response restores known credit", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const a = createJupiterCoordinator(store, 30), b = createJupiterCoordinator(store, 30);
  assert.equal(await a.acquire("first", false, signal), null);
  await a.release("first", 200, new Headers({ "x-ratelimit-remaining": "-2", "x-ratelimit-current": "12", "x-ratelimit-reset": reset(2000) }));
  assert.equal((await store(s => s.remaining)), -2);
  clock += 2000;
  assert.equal(await a.acquire("probe", false, signal), null);
  assert.notEqual(await b.acquire("second", false, signal), null);
  await a.release("probe", 200, new Headers({ "x-ratelimit-remaining": "7", "x-ratelimit-current": "3", "x-ratelimit-reset": reset(5000) }));
  assert.equal(await b.acquire("second", false, signal), null);
  clock += 120_000;
  assert.equal((await store(s => s.observed))?.limit, 10);
});

test("out of order response cannot overwrite newer quota", async () => {
  const store = localJupiterQuota(() => epoch);
  const c = createJupiterCoordinator(store, 30);
  await c.acquire("old", false, signal); await c.acquire("new", false, signal);
  await c.release("new", 200, new Headers({ "x-ratelimit-remaining": "3", "x-ratelimit-current": "7", "x-ratelimit-reset": reset(2000) }));
  await c.release("old", 200, new Headers({ "x-ratelimit-remaining": "9", "x-ratelimit-current": "1", "x-ratelimit-reset": reset(2000) }));
  assert.equal(await store(s => s.remaining), 2);
});

test("provider processing can reverse admission order", async () => {
  const store = localJupiterQuota(() => epoch);
  const c = createJupiterCoordinator(store, 30);
  await c.acquire("first", false, signal); await c.acquire("second", false, signal);
  await c.release("first", 200, new Headers({ "x-ratelimit-remaining": "8", "x-ratelimit-current": "2", "x-ratelimit-reset": reset(2000) }));
  await c.release("second", 200, new Headers({ "x-ratelimit-remaining": "9", "x-ratelimit-current": "1", "x-ratelimit-reset": reset(2000) }));
  assert.ok((await store(s => s.remaining))! <= 8);
});

test("a late older admission can reveal external exhaustion", async () => {
  const store = localJupiterQuota(() => epoch);
  const c = createJupiterCoordinator(store, 30);
  await c.acquire("first", false, signal); await c.acquire("second", false, signal);
  await c.release("second", 200, new Headers({ "x-ratelimit-remaining": "9", "x-ratelimit-current": "1", "x-ratelimit-reset": reset(2000) }));
  await c.release("first", 429, new Headers({ "x-ratelimit-remaining": "-2", "x-ratelimit-current": "12", "x-ratelimit-reset": reset(5000) }));
  assert.equal(await store(s => s.remaining), -3);
  assert.deepEqual(await c.acquire("extra", false, signal), { retryAt: epoch + 5000 });
});

test("missing probe headers and expired lease permit bounded later recovery", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock), c = createJupiterCoordinator(store, 10);
  await c.acquire("first", false, signal);
  await c.release("first", 429, new Headers({ "retry-after": "1" }));
  clock += 1000;
  assert.equal(await c.acquire("probe", true, signal), null);
  await c.release("probe", 200, new Headers());
  assert.notEqual(await c.acquire("early", true, signal), null);
  clock += 1000;
  assert.equal(await c.acquire("probe2", true, signal), null);
  clock += 6001;
  assert.equal(await c.acquire("recovered", false, signal), null);
});

test("recovery probe excludes concurrent executable requests", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock), c = createJupiterCoordinator(store, 10);
  await c.acquire("initial", false, signal);
  await c.release("initial", 200, new Headers({ "x-ratelimit-remaining": "1", "x-ratelimit-current": "9", "x-ratelimit-reset": reset(1000) }));
  clock += 1000;
  assert.equal(await c.acquire("probe", true, signal), null);
  assert.notEqual(await c.acquire("review", false, signal), null);
  await c.release("probe", 200, new Headers({ "x-ratelimit-remaining": "5", "x-ratelimit-current": "5", "x-ratelimit-reset": reset(3000) }));
  assert.equal(await c.acquire("review", false, signal), null);
});

test("an aborted admission starts nothing", async () => {
  const clock = epoch;
  const store = localJupiterQuota(() => clock);
  const coordinator = createJupiterCoordinator(store, 10);
  const aborted = new AbortController();
  aborted.abort();
  const refused = await coordinator.acquire("aborted", false, aborted.signal);
  assert.ok(refused && refused.retryAt >= epoch + 25);
  assert.deepEqual(await store(state => state.started), []);
});

test("an admission aborted while the shared store is busy starts nothing", async () => {
  const clock = epoch;
  const base = localJupiterQuota(() => clock);
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  let calls = 0;
  const store: JupiterQuotaStore = change => { calls++; return calls === 1 ? gate.then(() => base(change)) : base(change); };
  const coordinator = createJupiterCoordinator(store, 10);
  const controller = new AbortController();
  const pending = coordinator.acquire("aborted", false, controller.signal);
  controller.abort();
  open();
  const result = await pending;
  assert.ok(result && result.retryAt >= epoch + 25);
  assert.deepEqual(await base(state => state.started), []);
});

test("optional traffic leaves capacity reserved for an executable order", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const a = createJupiterCoordinator(store, 5), b = createJupiterCoordinator(store, 5);
  for (let i = 0; i < 4; i++) {
    assert.equal(await a.acquire(`quote-${i}`, true, signal), null);
    clock += 1;
  }
  const overflow = await b.acquire("quote-overflow", true, signal);
  assert.ok(overflow && overflow.retryAt > clock);
  assert.equal(await b.acquire("review", false, signal), null);
});

test("surfaces 429 without automatic upstream retry", async () => {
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
    if (status === 429) assert.equal(clock - before, 0);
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
  assert.equal(result.kind, "coordination-failure");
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

test("release retries persist original response once without repeating GET", async () => {
  for (const status of [200, 429, 503]) {
    let clock = epoch, releases = 0, gets = 0;
    const store = localJupiterQuota(() => clock);
    const base = createJupiterCoordinator(store, 10);
    const transport = createJupiterQuoteTransport({ apiKey: () => "fixture", now: () => clock,
      coordinator: { acquire: base.acquire, release: async (...args) => {
        releases++;
        if (releases === 1) { clock += 3000; throw new Error("temporary db failure"); }
        if (releases === 2) { await base.release(...args); throw new Error("commit acknowledgement lost"); }
        return base.release(...args);
      } },
      fetcher: async () => { gets++; return status === 200 ? Response.json({}, { headers: { "x-ratelimit-remaining": "-2", "x-ratelimit-current": "12", "x-ratelimit-reset": reset(10_000) } }) :
        new Response(null, { status, headers: { "retry-after": "10" } }); },
    });
    await transport(request);
    assert.equal(gets, 1);
    assert.equal(releases, 3);
    const state = await store(value => structuredClone(value));
    if (status === 200) assert.equal(state.remaining, -2);
    else assert.equal(state.blockedUntil, epoch + 10_000);
  }
});

test("failed release remains conservative after lease expires across instances", async () => {
  let clock = epoch, gets = 0;
  const store = localJupiterQuota(() => clock);
  const base = createJupiterCoordinator(store, 10), second = createJupiterCoordinator(store, 10);
  const transport = createJupiterQuoteTransport({ apiKey: () => "fixture", now: () => clock,
    coordinator: { acquire: base.acquire, release: async () => { throw new Error("db unavailable"); } },
    fetcher: async () => { gets++; return Response.json({}); } });
  assert.equal((await transport(request)).kind, "coordination-failure");
  assert.equal(gets, 1);
  clock += 6001;
  assert.equal(await second.acquire("probe", false, signal), null);
  assert.notEqual(await base.acquire("other", false, signal), null);
  assert.ok((await store(state => state.remaining))! < 0);
});

test("late release after orphan expiry still records a known cooldown", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock);
  const first = createJupiterCoordinator(store, 10), second = createJupiterCoordinator(store, 10);
  assert.equal(await first.acquire("late", false, signal), null);
  clock += 6001;
  assert.equal(await second.acquire("probe", false, signal), null);
  await first.release("late", 429, new Headers({ "retry-after": "20" }), epoch + 1000, true);
  await second.release("probe", 200, new Headers({ "x-ratelimit-remaining": "9", "x-ratelimit-current": "1", "x-ratelimit-reset": reset(8000) }), clock, true);
  assert.deepEqual(await first.acquire("extra", false, signal), { retryAt: epoch + 21_000 });
});

test("unknown outcome after dispatch permits only isolated recovery", async () => {
  const store = localJupiterQuota(() => epoch), c = createJupiterCoordinator(store, 10);
  await c.acquire("failed", false, signal);
  await c.release("failed", undefined, undefined, undefined, true);
  assert.equal(await c.acquire("probe", false, signal), null);
  assert.notEqual(await c.acquire("other", false, signal), null);
});

test("very late release retains absolute long Retry-After after orphan cleanup", async () => {
  let clock = epoch;
  const store = localJupiterQuota(() => clock), c = createJupiterCoordinator(store, 10);
  await c.acquire("late", false, signal);
  clock += 6001;
  await c.acquire("probe", false, signal);
  await c.release("probe", 200, new Headers(), clock, true);
  clock += 61_000;
  await c.acquire("cleanup", false, signal);
  await c.release("late", 503, new Headers({ "retry-after": "3600" }), epoch + 1000, true);
  assert.equal(await store(state => state.blockedUntil), epoch + 3_601_000);
  assert.deepEqual(await c.acquire("next", false, signal), { retryAt: epoch + 3_601_000 });
});

test("review waits briefly for a probe without a second GET", async () => {
  let clock = epoch, gets = 0;
  const store = localJupiterQuota(() => clock), c = createJupiterCoordinator(store, 10);
  await c.acquire("initial", false, signal);
  await c.release("initial", 429, new Headers({ "retry-after": "1" }), clock, true);
  clock += 1000;
  assert.equal(await c.acquire("probe", false, signal), null);
  const transport = createJupiterQuoteTransport({ apiKey: () => "fixture", coordinator: c, now: () => clock, jitter: () => 0,
    delay: async ms => { clock += ms; await c.release("probe", 200, new Headers({ "x-ratelimit-remaining": "9", "x-ratelimit-current": "1", "x-ratelimit-reset": reset(3000) }), clock, true); },
    fetcher: async () => { gets++; return Response.json({}); },
  });
  assert.equal((await transport(request)).kind, "response");
  assert.equal(gets, 1);
  assert.equal(clock, epoch + 1100);
});
