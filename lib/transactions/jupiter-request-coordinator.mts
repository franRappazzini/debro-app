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

/**
 * Jupiter applies one fixed limit per organisation over a 60-second sliding
 * window, so both the rolling count and the spacing between requests matter.
 * `capacity` is the configured requests-per-minute; admission enforces the
 * stricter of it and any provider-advertised organisation limit, a minimum
 * interval derived from that limit and any provider-reported exhaustion or
 * cooldown, atomically in the shared store.
 */
export function createJupiterCoordinator(store: JupiterQuotaStore, capacity: number) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 9_000) throw new Error("invalid-jupiter-capacity");
  const pace = (limit: number) => Math.ceil(windowMs / limit);
  return {
    acquire(id: string, optional: boolean, signal: AbortSignal) {
      return store((state, now) => {
        state.started = state.started.filter(at => at + windowMs > now);
        // Provider remaining applies only to its advertised window. Once that
        // window has elapsed, let the local rolling limit and the next response
        // establish capacity rather than carrying exhaustion into every window.
        if (state.remaining !== null && state.resetAt <= now) state.remaining = null;
        const observed = state.observed && state.observed.until > now ? state.observed : null;
        if (state.observed && !observed) state.observed = null;
        // The configured value is a local allowance; a provider-reported
        // organisation limit is the real ceiling and always wins when lower.
        const admittedCapacity = Math.min(capacity, observed?.limit ?? capacity);
        for (const [lease, expires] of Object.entries(state.active)) {
          if (expires <= now) delete state.active[lease];
        }
        // Keep a small share of the real provider bucket available for an
        // executable review when indicative traffic is busy across instances.
        const reserve = optional && admittedCapacity > 1 ? Math.max(1, Math.floor(admittedCapacity / 5)) : 0;
        const limit = admittedCapacity - reserve;
        const windowReady = state.started.length >= limit
          ? (state.started[state.started.length - limit] ?? now) + windowMs : now;
        // A burst of concurrent requests can never exceed the organisation
        // limit even when the rolling count has room: space admissions by the
        // interval implied by the effective limit.
        const interval = pace(admittedCapacity);
        const last = state.started.at(-1);
        const spacedReady = last === undefined ? now : Math.max(now, last + interval);
        const providerReady = state.remaining !== null && state.remaining <= reserve ? state.resetAt : now;
        const retryAt = Math.max(windowReady, spacedReady, providerReady, state.blockedUntil);
        if (signal.aborted || retryAt > now || optional && state.remaining !== null && state.remaining <= reserve) {
          return { retryAt: Math.max(retryAt, now + 25) };
        }
        state.started.push(now);
        state.active[id] = now + jupiterGetDeadlineMs + 1000;
        if (state.remaining !== null) {
          state.remaining = Math.max(0, state.remaining - 1);
          if (state.remaining === 0 && state.resetAt <= now) state.resetAt = now + interval;
        }
        return null;
      });
    },
    release(id: string, status?: number, headers?: Headers) {
      return store((state, now) => {
        if (state.active[id] === undefined) return null;
        delete state.active[id];
        if (!headers || status === undefined) return null;
        const rate = readJupiterRateHeaders(headers, now, status);
        const inFlight = Object.keys(state.active).length;
        // remaining + current is the advertised window size, which reveals the
        // actual organisation limit even when it is below the local setting.
        const advertised = rate.remaining !== null && rate.current !== null ? rate.remaining + rate.current : null;
        if (advertised !== null && advertised >= 1 && advertised <= 9_000) {
          state.observed = { limit: advertised, until: now + windowMs + 1000 };
        }
        // current counts this request too, so the provider's remaining figure
        // is authoritative; derive from the effective limit only when absent.
        const effective = state.observed && state.observed.until > now ? Math.min(capacity, state.observed.limit) : capacity;
        const remaining = rate.remaining ?? (rate.current === null ? null : Math.max(0, effective - rate.current));
        if (remaining !== null && (state.resetAt <= now || state.remaining === null || remaining - inFlight <= state.remaining)) {
          state.remaining = Math.max(0, remaining - inFlight);
          state.resetAt = Math.max(now + 25, rate.resetAt ?? now + Math.max(1000, pace(capacity)));
        }
        if (status === 429) {
          state.remaining = 0;
          state.blockedUntil = Math.max(state.blockedUntil, now + 25,
            rate.resetAt ?? (rate.retryAt === null ? now + 1000 : now), rate.retryAt ?? now);
          state.resetAt = state.blockedUntil;
        }
        if (status === 503 && rate.retryAt !== null) state.blockedUntil = Math.max(state.blockedUntil, rate.retryAt);
        return null;
      });
    },
  };
}

export function localJupiterQuota(now = Date.now): JupiterQuotaStore {
  const state = initialJupiterQuota();
  return async change => change(state, now());
}
