export type MarketObservationScope = {
  provider: string;
  schema: string;
  network: string;
  dataset: string;
  priceBasis: string;
};

export type MarketObservationPolicy = {
  freshMs: number;
  /** Maximum total age, including the fresh interval. */
  staleMs: number;
  omissionMs: number;
  batchSize: number;
  maxEntries?: number;
  concurrency?: number;
};

export type MarketObservation<T> = {
  kind: "observed";
  value: T;
  retrievedAt: number;
  /** Verified wall-clock observation time, when it is known. */
  observedAt: number | null;
  /** Provider ordering reference within the dataset, such as a block ID. */
  order?: number;
  partial?: boolean;
};

export type MarketBatchEntry<T> =
  | MarketObservation<T>
  | { kind: "omitted"; retrievedAt?: number }
  | { kind: "unavailable" };

export type MarketObservationResult<T> =
  | { mint: string; status: "fresh" | "stale"; observation: MarketObservation<T> }
  | { mint: string; status: "unavailable"; reason: "omitted"; retrievedAt: number }
  | { mint: string; status: "unavailable"; reason: "expired" | "provider" | "capacity" };

type Stamp = Pick<MarketObservation<unknown>, "retrievedAt" | "observedAt" | "order">;
type Entry<T> = MarketObservation<T> | { kind: "omitted"; retrievedAt: number; prior?: Stamp };
type Batch = { controller: AbortController; mints: readonly string[] };
type Flight = {
  readers: number;
  promise: Promise<void>;
  finish: () => void;
  batch?: Batch;
};

const defaults = { omissionMs: 60_000, maxEntries: 512, concurrency: 3 };
export const marketObservationPolicies = {
  price: { ...defaults, freshMs: 60_000, staleMs: 900_000, batchSize: 50 },
  stats: { ...defaults, freshMs: 300_000, staleMs: 900_000, batchSize: 100 },
  metadata: { ...defaults, freshMs: 86_400_000, staleMs: 86_400_000, batchSize: 100 },
} as const satisfies Record<string, MarketObservationPolicy>;

function older(next: Stamp, previous: Stamp) {
  if (previous.order !== undefined) {
    if (next.order === undefined) return true;
    if (next.order !== previous.order) return next.order < previous.order;
  }
  if (previous.observedAt !== null) {
    if (next.observedAt === null) return true;
    if (next.observedAt !== previous.observedAt) return next.observedAt < previous.observedAt;
  }
  return next.retrievedAt < previous.retrievedAt;
}

function validStamp(stamp: Stamp, now: number) {
  const validTime = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= now;
  return validTime(stamp.retrievedAt) &&
    (stamp.observedAt === null || validTime(stamp.observedAt) && stamp.observedAt <= stamp.retrievedAt) &&
    (stamp.order === undefined || Number.isSafeInteger(stamp.order) && stamp.order >= 0);
}

function stamp({ retrievedAt, observedAt, order }: Stamp): Stamp {
  return { retrievedAt, observedAt, order };
}

/**
 * Wallet-independent and instance-local. Keep one cache per dataset scope and
 * reuse it across full and targeted reads. Neither wallet nor session is a key.
 */
export function createMarketObservationCache<T>({
  scope,
  policy,
  load,
  now = Date.now,
}: {
  scope: MarketObservationScope;
  policy: MarketObservationPolicy;
  load: (mints: readonly string[], signal: AbortSignal) => Promise<ReadonlyMap<string, MarketBatchEntry<T>>>;
  now?: () => number;
}) {
  const { freshMs, staleMs, omissionMs, batchSize, maxEntries = defaults.maxEntries, concurrency = defaults.concurrency } = policy;
  if (![freshMs, staleMs, omissionMs, batchSize, maxEntries, concurrency].every(value => Number.isSafeInteger(value) && value > 0) ||
    staleMs < freshMs || batchSize > maxEntries) throw new RangeError("invalid-market-observation-policy");

  const { provider, schema, network, dataset, priceBasis } = scope;
  const prefix = JSON.stringify([provider, schema, network, dataset, priceBasis]);
  const key = (mint: string) => prefix + mint;
  const entries = new Map<string, Entry<T>>();
  const flights = new Map<string, Flight>();
  let active = 0;
  let scheduled = false;

  function store(mint: string, value: Entry<T>) {
    const id = key(mint);
    entries.delete(id);
    entries.set(id, value);
    if (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
  }

  function view(mint: string): MarketObservationResult<T> | undefined {
    const value = entries.get(key(mint));
    if (!value) return;
    if (value.kind === "omitted") {
      const age = now() - value.retrievedAt;
      if (age >= 0 && age < omissionMs) {
        return { mint, status: "unavailable", reason: "omitted", retrievedAt: value.retrievedAt };
      }
      return;
    }
    const age = now() - (value.observedAt ?? value.retrievedAt);
    if (age < 0 || age >= staleMs) return { mint, status: "unavailable", reason: "expired" };
    return { mint, status: age < freshMs ? "fresh" : "stale", observation: value };
  }

  function accept(mint: string, result: MarketBatchEntry<T> | undefined) {
    const current = entries.get(key(mint));
    const previous = current?.kind === "omitted" ? current.prior : current;
    const time = now();
    if (result?.kind === "omitted") {
      const retrievedAt = result.retrievedAt ?? time;
      if (!Number.isSafeInteger(retrievedAt) || retrievedAt < 0 || retrievedAt > time || time - retrievedAt >= omissionMs ||
        current && retrievedAt < current.retrievedAt) return;
      store(mint, { kind: "omitted", retrievedAt, prior: previous && stamp(previous) });
      return;
    }
    if (result?.kind !== "observed" || !validStamp(result, time) ||
      current?.kind === "omitted" && result.retrievedAt < current.retrievedAt || previous && older(result, previous)) return;
    store(mint, result);
  }

  async function run(batch: Batch, selected: readonly (readonly [string, Flight])[]) {
    let result: ReadonlyMap<string, MarketBatchEntry<T>> | undefined;
    try {
      if (!batch.controller.signal.aborted) result = await load(batch.mints, batch.controller.signal);
    } catch {
      // A transport, quota, parser or coordination failure is transient.
    } finally {
      for (const [mint, flight] of selected) {
        if (flights.get(mint) === flight) flights.delete(mint);
        if (flight.readers && !batch.controller.signal.aborted) accept(mint, result?.get(mint));
        flight.finish();
      }
      active--;
      schedule();
    }
  }

  function schedule() {
    if (scheduled || active >= concurrency) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const pending = [...flights].filter(([, flight]) => !flight.batch).map(([mint]) => mint).sort();
      const batches: { batch: Batch; selected: (readonly [string, Flight])[] }[] = [];
      for (let start = 0; start < pending.length && active < concurrency; start += batchSize) {
        const mints = pending.slice(start, start + batchSize);
        const batch: Batch = { controller: new AbortController(), mints };
        const selected = mints.map(mint => [mint, flights.get(mint)!] as const);
        for (const [, flight] of selected) flight.batch = batch;
        active++;
        batches.push({ batch, selected });
      }
      for (const { batch, selected } of batches) void run(batch, selected);
    });
  }

  function join(mint: string) {
    let flight = flights.get(mint);
    if (!flight) {
      if (flights.size >= maxEntries) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      flight = { readers: 0, promise, finish: resolve };
      flights.set(mint, flight);
    }
    flight.readers++;
    return flight;
  }

  function leave(mint: string, flight: Flight) {
    if (--flight.readers || flights.get(mint) !== flight) return;
    const batch = flight.batch;
    if (!batch) {
      flights.delete(mint);
      flight.finish();
    } else if (batch.mints.every(item => {
      const pending = flights.get(item);
      return pending?.batch !== batch || !pending.readers;
    })) {
      for (const item of batch.mints) if (flights.get(item)?.batch === batch) flights.delete(item);
      batch.controller.abort();
    }
  }

  async function read(mints: readonly string[], signal?: AbortSignal): Promise<MarketObservationResult<T>[]> {
    signal?.throwIfAborted();
    const joined: [string, Flight][] = [];
    const stopped = Promise.withResolvers<never>();
    const abort = () => stopped.reject(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });

    try {
      const results = [...new Set(mints)].map(async (mint): Promise<MarketObservationResult<T>> => {
        const retained = view(mint);
        const current = entries.get(key(mint));
        const recentlyRetrieved = current?.kind === "observed" && now() - current.retrievedAt < freshMs;
        if (current && retained && (recentlyRetrieved || current.kind === "omitted")) {
          store(mint, current);
          return retained;
        }
        const flight = join(mint);
        if (!flight) return retained ?? { mint, status: "unavailable", reason: "capacity" };
        joined.push([mint, flight]);
        await flight.promise;
        return view(mint) ?? { mint, status: "unavailable", reason: "provider" };
      });
      schedule();
      const result = await Promise.race([Promise.all(results), stopped.promise]);
      signal?.throwIfAborted();
      return result;
    } finally {
      signal?.removeEventListener("abort", abort);
      for (const [mint, flight] of joined) leave(mint, flight);
    }
  }

  return { read };
}
