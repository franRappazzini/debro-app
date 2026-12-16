/**
 * One foreground refresh loop for a shared React Query dataset. It is pure
 * scheduling state plus injected timers so the interval, visibility, retry and
 * backoff behavior can be verified with a deterministic clock.
 */
export type RefreshPolicy = { intervalMs: number; minBackoffMs: number; maxBackoffMs: number };

export type RefreshState = { failures: number; failedAt: number; limitedUntil: number };

export const initialRefreshState: RefreshState = { failures: 0, failedAt: 0, limitedUntil: 0 };

export function refreshBackoffMs(failures: number, policy: RefreshPolicy) {
  if (failures <= 0) return 0;
  return Math.min(policy.maxBackoffMs, policy.minBackoffMs * 2 ** Math.min(failures - 1, 30));
}

/** Milliseconds until the next allowed attempt. Zero means a refresh is due now. */
export function nextRefreshDelay(state: RefreshState, dataUpdatedAt: number, now: number, policy: RefreshPolicy) {
  const intervalDue = dataUpdatedAt > 0 ? dataUpdatedAt + policy.intervalMs : now;
  const failureDue = state.failures > 0 ? state.failedAt + refreshBackoffMs(state.failures, policy) : now;
  return Math.max(0, Math.max(intervalDue, failureDue, state.limitedUntil) - now);
}

export function refreshSucceeded(): RefreshState {
  return initialRefreshState;
}

export function refreshFailed(state: RefreshState, now: number, retryAfterMs?: number): RefreshState {
  const limitedUntil = retryAfterMs !== undefined && retryAfterMs > 0 ? now + retryAfterMs : 0;
  return {
    failures: Math.min(state.failures + 1, 31),
    failedAt: now,
    limitedUntil: Math.max(state.limitedUntil, limitedUntil),
  };
}

export type RefreshLoopOptions = {
  now: () => number;
  /** Foreground only: hidden documents never start a request. */
  visible: () => boolean;
  /** The shared query still has an enabled consumer. */
  active: () => boolean;
  dataUpdatedAt: () => number;
  refresh: () => Promise<unknown>;
  policy: RefreshPolicy;
  retryAfterMs?: (error: unknown) => number | undefined;
  /** Bound one attempt so a hung transport cannot wedge the single owner. */
  refreshTimeoutMs?: number;
  /** Release the underlying request when the attempt is abandoned. */
  onTimeout?: () => void;
  setTimer: (callback: () => void, delay: number) => unknown;
  clearTimer: (handle: unknown) => void;
  minimumDelayMs?: number;
};

export function createRefreshLoop(options: RefreshLoopOptions) {
  let state = initialRefreshState;
  let timer: unknown;
  let attemptReject: (() => void) | undefined;
  let stopped = true;
  let running = false;
  const clear = () => {
    if (timer === undefined) return;
    options.clearTimer(timer);
    timer = undefined;
  };
  const schedule = () => {
    if (stopped) return;
    clear();
    // Nothing to do while hidden or without an enabled consumer. A focus,
    // visibility, reconnect or observer event wakes the loop instead of a
    // permanent idle timer.
    if (!options.active() || !options.visible()) return;
    const delay = nextRefreshDelay(state, options.dataUpdatedAt(), options.now(), options.policy);
    timer = options.setTimer(() => { void attempt(); }, Math.max(delay, options.minimumDelayMs ?? 1_000));
  };
  const boundedRefresh = () => {
    const refresh = options.refresh();
    const timeout = options.refreshTimeoutMs;
    if (timeout === undefined) return refresh;
    return new Promise<unknown>((resolve, reject) => {
      const release = () => { attemptReject = undefined; };
      const handle = options.setTimer(() => {
        release();
        options.onTimeout?.();
        reject(new Error("refresh-timeout"));
      }, timeout);
      attemptReject = () => {
        release();
        options.clearTimer(handle);
        reject(new Error("refresh-stopped"));
      };
      refresh.then(
        value => { release(); options.clearTimer(handle); resolve(value); },
        error => { release(); options.clearTimer(handle); reject(error); },
      );
    });
  };
  const attempt = async () => {
    timer = undefined;
    if (stopped || running) return;
    if (!options.visible() || !options.active()) {
      schedule();
      return;
    }
    // Another owner (manual refresh, targeted asset refresh) may have
    // succeeded after our last failure; do not keep its backoff.
    if (state.failures > 0 && options.dataUpdatedAt() > state.failedAt) state = refreshSucceeded();
    if (nextRefreshDelay(state, options.dataUpdatedAt(), options.now(), options.policy) > 0) {
      schedule();
      return;
    }
    running = true;
    try {
      await boundedRefresh();
      state = refreshSucceeded();
    } catch (error) {
      state = refreshFailed(state, options.now(), options.retryAfterMs?.(error));
    } finally {
      running = false;
      schedule();
    }
  };
  return {
    start() {
      if (!stopped) return;
      stopped = false;
      void attempt();
    },
    stop() {
      stopped = true;
      attemptReject?.();
      clear();
    },
    /** Focus, visibility return, reconnect or a new consumer: act only when due. */
    wake() {
      if (stopped || running) return;
      clear();
      void attempt();
    },
    state: () => state,
  };
}
