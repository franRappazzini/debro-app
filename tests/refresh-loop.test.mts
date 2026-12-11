import assert from "node:assert/strict";
import test from "node:test";
import {
  createRefreshLoop,
  nextRefreshDelay,
  refreshFailed,
  refreshSucceeded,
  type RefreshPolicy,
} from "../lib/data/refresh-loop.mts";

const policy: RefreshPolicy = { intervalMs: 60_000, minBackoffMs: 60_000, maxBackoffMs: 300_000 };
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function harness(options: {
  visible?: () => boolean;
  active?: () => boolean;
  refresh?: () => Promise<unknown>;
  retryAfterMs?: (error: unknown) => number | undefined;
  refreshTimeoutMs?: number;
  onTimeout?: () => void;
  dataUpdatedAt?: number;
} = {}) {
  let now = 1_000_000;
  let dataUpdatedAt = options.dataUpdatedAt ?? 0;
  let calls = 0;
  let visible = options.visible ?? (() => true);
  let active = options.active ?? (() => true);
  let nextId = 0;
  const pending = new Map<number, { at: number; run: () => void }>();
  const loop = createRefreshLoop({
    now: () => now,
    visible: () => visible(),
    active: () => active(),
    dataUpdatedAt: () => dataUpdatedAt,
    refresh: async () => {
      calls++;
      await (options.refresh?.() ?? Promise.resolve());
      dataUpdatedAt = now;
    },
    retryAfterMs: options.retryAfterMs,
    refreshTimeoutMs: options.refreshTimeoutMs,
    onTimeout: options.onTimeout,
    policy,
    setTimer: (run, delay) => {
      const id = ++nextId;
      pending.set(id, { at: now + delay, run });
      return id;
    },
    clearTimer: handle => { pending.delete(handle as number); },
  });
  return {
    loop,
    get calls() { return calls; },
    get pending() { return [...pending.values()].map(timer => timer.at - now).sort((a, b) => a - b); },
    setVisible(value: boolean) { visible = () => value; },
    setActive(value: boolean) { active = () => value; },
    setDataUpdatedAt(value: number) { dataUpdatedAt = value; },
    now: () => now,
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        pending.delete(due[0]);
        due[1].run();
        await flush();
      }
      now = target;
    },
  };
}

test("a cold dataset refreshes immediately, then on the interval, and never before it", async () => {
  const clock = harness();
  clock.loop.start();
  await flush();
  assert.equal(clock.calls, 1);
  await clock.advance(59_999);
  assert.equal(clock.calls, 1);
  await clock.advance(1);
  assert.equal(clock.calls, 2);
  assert.deepEqual(clock.pending, [60_000]);
});

test("recent data waits for its remaining interval instead of refreshing on mount", async () => {
  const clock = harness({ dataUpdatedAt: 1_000_000 - 30_000 });
  clock.loop.start();
  assert.equal(clock.calls, 0);
  await clock.advance(29_999);
  assert.equal(clock.calls, 0);
  await clock.advance(1);
  assert.equal(clock.calls, 1);
});

test("concurrent wakes join one in-flight refresh", async () => {
  let finish!: () => void;
  const clock = harness({ refresh: () => new Promise<void>(resolve => { finish = resolve; }) });
  clock.loop.start();
  clock.loop.wake();
  clock.loop.wake();
  assert.equal(clock.calls, 1);
  finish();
  await flush();
  assert.equal(clock.calls, 1);
});

test("failures back off exponentially up to the cap and success resets", async () => {
  let fail = true;
  const clock = harness({ refresh: async () => { if (fail) throw new Error("offline"); } });
  clock.loop.start();
  await flush();
  assert.equal(clock.calls, 1);
  await clock.advance(60_000);
  assert.equal(clock.calls, 2);
  await clock.advance(120_000);
  assert.equal(clock.calls, 3);
  await clock.advance(240_000);
  assert.equal(clock.calls, 4);
  await clock.advance(300_000);
  assert.equal(clock.calls, 5);
  fail = false;
  await clock.advance(300_000);
  assert.equal(clock.calls, 6);
  await clock.advance(60_000);
  assert.equal(clock.calls, 7);
});

test("a successful observation from another owner clears the failure backoff", async () => {
  let fail = true;
  const clock = harness({ refresh: async () => { if (fail) throw new Error("offline"); } });
  clock.loop.start();
  await flush();
  await clock.advance(60_000);
  assert.equal(clock.calls, 2);
  // Two failures back off for two minutes, but an external refresh succeeds now.
  await clock.advance(10_000);
  fail = false;
  clock.setDataUpdatedAt(clock.now());
  clock.loop.wake();
  await clock.advance(59_999);
  assert.equal(clock.calls, 2);
  await clock.advance(1);
  assert.equal(clock.calls, 3);
});

test("Retry-After blocks attempts past the exponential deadline", async () => {
  const clock = harness({
    refresh: async () => { throw new Error("rate limited"); },
    retryAfterMs: () => 120_000,
  });
  clock.loop.start();
  await flush();
  await clock.advance(60_001);
  assert.equal(clock.calls, 1);
  await clock.advance(59_999);
  assert.equal(clock.calls, 2);
});

test("hidden documents and datasets without an enabled consumer never refresh", async () => {
  const clock = harness();
  clock.setVisible(false);
  clock.loop.start();
  await flush();
  assert.equal(clock.calls, 0);
  clock.setVisible(true);
  clock.loop.wake();
  await flush();
  assert.equal(clock.calls, 1);

  const idle = harness();
  idle.setActive(false);
  idle.loop.start();
  await flush();
  assert.equal(idle.calls, 0);
  idle.setActive(true);
  idle.loop.wake();
  await flush();
  assert.equal(idle.calls, 1);
});

test("a hung refresh times out and backs off instead of wedging the owner", async () => {
  let timeouts = 0;
  const clock = harness({ refresh: () => new Promise<void>(() => {}), refreshTimeoutMs: 30_000, onTimeout: () => { timeouts++; } });
  clock.loop.start();
  assert.equal(clock.calls, 1);
  await clock.advance(29_999);
  assert.deepEqual(clock.pending, [1]);
  await clock.advance(1);
  assert.deepEqual(clock.pending, [60_000]);
  assert.equal(timeouts, 1);
  clock.loop.stop();
});

test("stopping during an in-flight timed attempt clears its timer and releases the loop", async () => {
  let timeouts = 0;
  const clock = harness({ refresh: () => new Promise<void>(() => {}), refreshTimeoutMs: 30_000, onTimeout: () => { timeouts++; } });
  clock.loop.start();
  assert.equal(clock.calls, 1);
  clock.loop.stop();
  await clock.advance(60_000);
  assert.equal(timeouts, 0);
  assert.deepEqual(clock.pending, []);
});

test("stopping the owner clears its timer and no later attempt runs", async () => {
  const clock = harness();
  clock.loop.start();
  await flush();
  clock.loop.stop();
  assert.deepEqual(clock.pending, []);
  await clock.advance(10 * 60_000);
  assert.equal(clock.calls, 1);
});

test("pure scheduling state reports the interval, backoff and rate-limit deadline", () => {
  assert.equal(nextRefreshDelay(refreshSucceeded(), 0, 1_000, policy), 0);
  assert.equal(nextRefreshDelay(refreshSucceeded(), 10_000, 30_000, policy), 40_000);
  const failed = refreshFailed(refreshSucceeded(), 100_000);
  assert.equal(nextRefreshDelay(failed, 10_000, 100_000, policy), 60_000);
  const again = refreshFailed(failed, 160_000);
  assert.equal(nextRefreshDelay(again, 10_000, 160_000, policy), 120_000);
  const limited = refreshFailed(refreshSucceeded(), 100_000, 90_000);
  assert.equal(nextRefreshDelay(limited, 10_000, 100_000, policy), 90_000);
  assert.equal(nextRefreshDelay(refreshSucceeded(), 10_000, 1_000_000, policy), 0);
});
