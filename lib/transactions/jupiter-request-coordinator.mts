const windowMs = 60_000;
export const jupiterGetDeadlineMs = 5_000;

export type JupiterQuotaState = {
  started: number[];
  active: Record<string, number>;
  blockedUntil: number;
  remaining: number | null;
  resetAt: number;
  /** Provider-advertised organisation limit, valid until `until` (optional for legacy rows). */
  observed?: { limit: number; until: number } | null;
  serial?: number;
  headerSerial?: number;
  leaseSerial?: Record<string, number>;
  probe?: string | null;
  orphan?: Record<string, { serial: number; until: number }>;
  pacedUntil?: number;
  interactiveUntil?: number;
};
export const initialJupiterQuota = (): JupiterQuotaState => ({
  started: [], active: {}, blockedUntil: 0, remaining: null, resetAt: 0, observed: null,
});
export type JupiterQuotaStore = <T>(change: (state: JupiterQuotaState, now: number) => T) => Promise<T>;

function numberHeader(value: string | null) {
  if (value === null || !/^-?\d{1,15}$/u.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

export function readJupiterRateHeaders(headers: Headers, now: number, status: number) {
  const bucket = status === 200 || status === 429;
  const current = bucket ? numberHeader(headers.get("x-ratelimit-current")) : null;
  const remaining = bucket ? numberHeader(headers.get("x-ratelimit-remaining")) : null;
  const reset = bucket ? numberHeader(headers.get("x-ratelimit-reset")) : null;
  // x-ratelimit-reset is the absolute Unix time (seconds) at which the oldest
  // request in Jupiter's sliding window ages out and one slot frees up.
  const resetAt = reset === null ? null : reset * 1000;
  const retry = status === 429 || status === 503 ? headers.get("retry-after") : null;
  const seconds = numberHeader(retry);
  const retryAt = seconds === null
    ? retry && /GMT$/u.test(retry) ? Date.parse(retry) : NaN
    : seconds >= 0 && seconds <= 86_400 ? now + seconds * 1000 : NaN;
  return {
    current: current !== null && current >= 0 ? current : null,
    remaining,
    resetAt: resetAt !== null && resetAt >= now - 1000 && resetAt <= now + windowMs + 1000 ? resetAt : null,
    retryAt: Number.isFinite(retryAt) && retryAt >= now && retryAt <= now + 86_400_000 ? retryAt : null,
  };
}

/** Shared sliding-window admissions and conservative recovery from provider exhaustion. */
export function createJupiterCoordinator(store: JupiterQuotaStore, capacity: number, minimumSpacingMs = 0) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 9_000) throw new Error("invalid-jupiter-capacity");
  if (!Number.isSafeInteger(minimumSpacingMs) || minimumSpacingMs < 0 || minimumSpacingMs > windowMs) {
    throw new Error("invalid-jupiter-spacing");
  }
  return {
    acquire(id: string, optional: boolean, signal: AbortSignal) {
      return store((state, now) => {
        state.started = state.started.filter(at => at + windowMs > now);
        state.leaseSerial ??= {};
        state.orphan ??= {};
        for (const [lease, entry] of Object.entries(state.orphan)) if (entry.until <= now) delete state.orphan[lease];
        for (const [lease, expires] of Object.entries(state.active)) {
          if (expires <= now) {
            delete state.active[lease];
            if (minimumSpacingMs) state.pacedUntil = Math.max(state.pacedUntil ?? 0, expires + minimumSpacingMs);
            state.orphan[lease] = { serial: state.leaseSerial[lease] ?? 0, until: now + windowMs };
            delete state.leaseSerial[lease];
            if (state.probe === lease) state.probe = null;
            // The dispatch may have received a response that could not be
            // persisted. Do not treat previously known credit as current.
            state.remaining = Math.min(state.remaining ?? 0, 0);
            state.resetAt = Math.max(state.resetAt, now);
          }
        }
        // The advertised cap persists across idle windows by design: only a
        // newer provider header may raise it, never an arbitrary timer.
        const limit = Math.min(capacity, state.observed?.limit ?? capacity);
        const reserve = optional && (limit > 1 || minimumSpacingMs > 0) ? Math.max(1, Math.floor(limit / 5)) : 0;
        const localLimit = limit - reserve;
        const windowReady = localLimit === 0 ? now + windowMs : state.started.length >= localLimit
          ? (state.started[state.started.length - localLimit] ?? now) + windowMs : now;
        const exhausted = state.remaining !== null && state.remaining <= reserve;
        // A reset only permits one recovery probe; it does not refill credit.
        const probeDue = exhausted && state.resetAt <= now && !state.probe && Object.keys(state.active).length === 0;
        const providerReady = state.probe ? now + 100 :
          exhausted && !probeDue ? Math.max(state.resetAt, now + 25) : now;
        const eligibleAt = Math.max(windowReady, providerReady, state.blockedUntil);
        // A paced row allows one in-flight request, so a delayed transport
        // cannot dispatch alongside a later admission. Poll briefly for a
        // release only on the existing deadline-bounded interactive path.
        const pacedAt = minimumSpacingMs
          ? Math.max(state.pacedUntil ?? 0, Object.keys(state.active).length > 0 ? now + 250 : 0) : 0;
        const priorityAt = minimumSpacingMs && optional ? state.interactiveUntil ?? 0 : 0;
        const retryAt = Math.max(eligibleAt, pacedAt, priorityAt);
        if (signal.aborted) return { retryAt: Math.max(retryAt, now + 25) };
        if (retryAt > now) {
          // An interactive caller waiting briefly on pacing, provider
          // recovery or the sliding window gets first use of the next slot.
          // Let abandoned demand expire within one GET deadline.
          if (minimumSpacingMs && !optional && retryAt <= now + jupiterGetDeadlineMs) {
            state.interactiveUntil = Math.max(state.interactiveUntil ?? 0, now + jupiterGetDeadlineMs);
          }
          return { retryAt: Math.max(retryAt, now + 25) };
        }
        if (minimumSpacingMs && !optional) state.interactiveUntil = 0;
        const serial = (state.serial ?? 0) + 1;
        state.serial = serial;
        state.leaseSerial[id] = serial;
        state.started.push(now);
        state.active[id] = now + jupiterGetDeadlineMs + 1000;
        if (probeDue) state.probe = id;
        if (state.remaining !== null) state.remaining--;
        return null;
      });
    },
    release(id: string, status?: number, headers?: Headers, receivedAt?: number, dispatched = false) {
      return store((state, now) => {
        const orphan = state.orphan?.[id];
        if (state.active[id] === undefined && !orphan) {
          // A retry can arrive after a committed release or after orphan
          // retention elapsed. Only add restrictions. When paced, anchor
          // relative hints to the database clock even for late observations.
          if (headers && status !== undefined && receivedAt !== undefined) {
            const lateAt = minimumSpacingMs ? now : receivedAt;
            const late = readJupiterRateHeaders(headers, lateAt, status);
            if (late.remaining !== null) state.remaining = Math.min(state.remaining ?? late.remaining, late.remaining);
            const fallback = minimumSpacingMs && status === 429 && late.resetAt === null && late.retryAt === null
              ? lateAt + 1000 : 0;
            const until = Math.max(late.retryAt ?? 0, status === 429 ? late.resetAt ?? 0 : 0, fallback);
            if (status === 429) state.remaining = Math.min(state.remaining ?? 0, 0);
            if (until > now) {
              state.blockedUntil = Math.max(state.blockedUntil, until);
              state.resetAt = Math.max(state.resetAt, until);
            }
          }
          return null;
        }
        if (minimumSpacingMs) state.pacedUntil = Math.max(state.pacedUntil ?? 0, now + minimumSpacingMs);
        const serial = state.leaseSerial?.[id] ?? orphan?.serial ?? 0;
        delete state.active[id];
        if (state.orphan) delete state.orphan[id];
        if (state.leaseSerial) delete state.leaseSerial[id];
        const probe = state.probe === id;
        if (probe) state.probe = null;
        // Use the locked database clock for paced cooldown. Relative hints
        // should never be shortened by a slow or skewed application clock.
        const observedAt = minimumSpacingMs ? now : receivedAt ?? now;
        const rate = headers && status !== undefined ? readJupiterRateHeaders(headers, observedAt, status) : null;
        // Older responses cannot replace newer observations. Subtract all local
        // admissions since the request began, including completed ones.
        if (rate && rate.remaining !== null) {
          state.headerSerial = Math.max(serial, state.headerSerial ?? 0);
          const advertised = rate.current === null ? null : rate.current + rate.remaining;
          if (advertised !== null && advertised >= 1 && advertised <= 9_000 && serial >= state.headerSerial) {
            state.observed = { limit: advertised, until: now + windowMs };
          }
          const earlierInFlight = Object.values(state.leaseSerial ?? {}).filter(value => value < serial).length;
          const remaining = rate.remaining - ((state.serial ?? serial) - serial) - earlierInFlight;
          // Responses to overlapping requests can arrive in a different order
          // from provider processing. Only an isolated probe can raise credit.
          state.remaining = state.remaining === null || probe && state.blockedUntil <= now ? remaining : Math.min(state.remaining, remaining);
          if (remaining <= 0 || probe || state.remaining === remaining) {
            state.resetAt = Math.max(now + 25, rate.resetAt ?? now + 1000);
          }
        } else if (probe && (!rate || rate.remaining === null)) {
          // Missing headers cannot establish new credit. Retry a single probe
          // after Jupiter's documented default backoff.
          state.resetAt = now + 1000;
        }
        if (dispatched && status === undefined) {
          state.remaining = Math.min(state.remaining ?? 0, 0);
          state.resetAt = Math.max(state.resetAt, now);
        }
        if (status === 429) {
          if (state.remaining === null || state.remaining > 0) state.remaining = 0;
          state.blockedUntil = Math.max(state.blockedUntil, now + 25,
            rate?.resetAt ?? (rate?.retryAt == null ? observedAt + 1000 : observedAt), rate?.retryAt ?? observedAt);
          state.resetAt = Math.max(state.resetAt, state.blockedUntil);
        }
        if (status === 503 && rate?.retryAt != null) state.blockedUntil = Math.max(state.blockedUntil, rate.retryAt);
        return null;
      });
    },
  };
}

export function localJupiterQuota(now = Date.now): JupiterQuotaStore {
  const state = initialJupiterQuota();
  return async change => change(state, now());
}
