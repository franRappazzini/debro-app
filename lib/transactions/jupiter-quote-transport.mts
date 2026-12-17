import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { createJupiterCoordinator, jupiterGetDeadlineMs, localJupiterQuota, readJupiterRateHeaders } from "./jupiter-request-coordinator.mts";
import { address } from "@solana/kit";
import { env } from "node:process";
import { jupiterReadAllowed, developmentJupiterContext, usesJupiterFixtureFetch } from "./jupiter-preview-policy.mts";
import type { DevelopmentJupiterAccess } from "./development-jupiter";
import { exactInOrderParams, type JupiterQuoteRequest, type JupiterRouter } from "./jupiter-contract.mts";

const orderUrl = "https://api.jup.ag/swap/v2/order";
const maxResponseBytes = 128 * 1024;
export type OrderOptions = { slippageBps?: number; excludeRouter?: JupiterRouter; excludeRouters?: readonly JupiterRouter[] };
export type JupiterGetBudget = { remaining: number; deadline: number; signal?: AbortSignal };
type GetContext = { build?: boolean; budget?: JupiterGetBudget; optional?: boolean; diagnostic?: boolean; indicative?: boolean; shareOrder?: boolean };
type OrderResult =
  | { kind: "response"; status: number; body: unknown }
  | { kind: "missing-credentials" }
  | { kind: "rate-limited" | "timeout" | "provider-failure" | "coordination-failure" | "malformed-response"; status?: number; retryAt?: number };

// Standalone callers use a conservative local schedule. The deployed canary
// injects its PostgreSQL organization-bucket coordinator for every GET.
const standalone = createJupiterCoordinator(localJupiterQuota(), 30);

export async function readJupiterJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("missing-jupiter-body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let json = "";
  try {
    if (Number(response.headers.get("content-length")) > maxResponseBytes) throw new Error("jupiter-body-too-large");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) throw new Error("jupiter-body-too-large");
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function createOrderGet({
  fetcher: suppliedFetch,
  apiKey = () => env.JUPITER_API_KEY,
  coordinator: suppliedCoordinator,
  development,
  now = Date.now,
  delay = (ms: number, signal: AbortSignal) => wait(ms, undefined, { signal }),
  jitter = () => Math.floor(Math.random() * 80),
}: {
  fetcher?: typeof fetch; apiKey?: () => string | undefined;
  coordinator?: ReturnType<typeof createJupiterCoordinator>;
  development?: DevelopmentJupiterAccess;
  now?: () => number; delay?: (ms: number, signal: AbortSignal) => Promise<void>; jitter?: () => number;
} = {}) {
  if (typeof window !== "undefined") throw new Error("jupiter-server-only");
  const fixture = usesJupiterFixtureFetch(suppliedFetch);
  const fetcher = suppliedFetch ?? fetch;
  const coordinator = development?.coordinator ?? suppliedCoordinator ?? (fixture ? createJupiterCoordinator(localJupiterQuota(), 9000) : standalone);
  const mayDispatch = () => development
    ? development.use === "trading" && Boolean(developmentJupiterContext(env, "trading")) && development.allowsDispatch()
    : jupiterReadAllowed(env, fixture);
  const flights = new Map<string, { promise: Promise<OrderResult>; controller: AbortController; subscribers: number }>();

  async function exchange(url: URL, key: string, optional: boolean, signal: AbortSignal): Promise<OrderResult> {
    if (!mayDispatch()) return { kind: "coordination-failure" };
    const id = randomUUID();
    // A shared-store failure is coordination unavailability, not provider
    // throttling: report it distinctly so callers can show a truthful state.
    const acquired = await coordinator.acquire(id, optional, signal).catch(error => ({ failure: error }));
    if (acquired && "failure" in acquired) return { kind: "coordination-failure", retryAt: now() + 1000 };
    if (acquired) return { kind: "rate-limited", retryAt: acquired.retryAt };
    let response: Response | undefined;
    let receivedAt: number | undefined;
    let dispatched = false;
    let result: OrderResult;
    try {
      signal.throwIfAborted();
      if (!mayDispatch()) throw new Error("jupiter-deployment-held");
      dispatched = true;
      response = await fetcher(url, {
        method: "GET", headers: { "x-api-key": key, Accept: "application/json" },
        redirect: "error", cache: "no-store", signal,
      });
      receivedAt = now();
      if (!([200, 400].includes(response.status))) {
        void response.body?.cancel().catch(() => {});
        const { resetAt, retryAt } = readJupiterRateHeaders(response.headers, now(), response.status);
        const retry = response.status === 429
          ? Math.max(now() + 25, resetAt ?? (retryAt === null ? now() + 1000 : 0), retryAt ?? 0)
          : [500, 502, 503, 504].includes(response.status) ? retryAt ?? now() : undefined;
        result = { kind: response.status === 429 ? "rate-limited" : "provider-failure", status: response.status, retryAt: retry };
      } else {
        try {
          result = { kind: "response", status: response.status, body: await readJupiterJson(response) };
        } catch {
          result = signal.aborted ? { kind: "timeout", retryAt: now() } : { kind: "malformed-response", status: response.status };
        }
      }
    } catch {
      result = !mayDispatch() && !dispatched ? { kind: "coordination-failure" }
        : { kind: signal.aborted ? "timeout" : "provider-failure", retryAt: now() };
    }
    // Repeating this exact release is idempotent even if the database
    // committed but its acknowledgement was lost. Never repeat the GET.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await coordinator.release(id, response?.status, response?.headers, receivedAt, dispatched);
        return result;
      } catch {
        if (attempt < 2) await wait(50);
      }
    }
    return { kind: "coordination-failure", retryAt: now() + 1000 };
  }

  async function subscribe(url: URL, key: string, signal: AbortSignal, share: boolean, optional: boolean) {
    if (signal.aborted) return { kind: "timeout" } as const;
    if (!share) return exchange(url, key, optional, signal);
    const name = url.search;
    let flight = flights.get(name);
    if (!flight || flight.controller.signal.aborted) {
      const controller = new AbortController();
      const promise = exchange(url, key, optional, AbortSignal.any([controller.signal, AbortSignal.timeout(jupiterGetDeadlineMs)]));
      flight = { controller, promise, subscribers: 0 };
      flights.set(name, flight);
      const current = flight;
      void promise.finally(() => { if (flights.get(name) === current) flights.delete(name); });
    }
    const selected = flight;
    selected.subscribers++;
    let cancel: () => void = () => {};
    try {
      return await Promise.race([selected.promise, new Promise<OrderResult>(resolve => {
        cancel = () => resolve({ kind: "timeout" });
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) cancel();
      })]);
    } finally {
      signal.removeEventListener("abort", cancel);
      if (--selected.subscribers === 0) selected.controller.abort();
    }
  }

  return async (request: JupiterQuoteRequest, taker?: string, options?: "metis" | "jupiterz" | OrderOptions,
    context: GetContext = {}): Promise<OrderResult> => {
    // The configured Development key shares the frozen canary organisation.
    // Standalone indicative quotes must respect the same activation hold.
    if (!mayDispatch()) return { kind: "coordination-failure" };
    const key = development?.apiKey ?? apiKey()?.trim();
    if (!key) return { kind: "missing-credentials" };

    const url = new URL(context.build ? "https://api.jup.ag/swap/v2/build" : orderUrl);
    const params = exactInOrderParams(request);
    if (taker !== undefined) params.set("taker", taker);
    if (typeof options === "string") {
      params.set("excludeRouters", ["metis", "jupiterz", "dflow", "okx"].filter(router => router !== options).join(","));
    } else {
      if (options?.slippageBps !== undefined) params.set("slippageBps", String(options.slippageBps));
      const routes = options?.excludeRouters ?? (options?.excludeRouter ? [options.excludeRouter] : []);
      if (routes.length) params.set("excludeRouters", [...new Set(routes)].sort().join(","));
    }
    if (context.build) {
      params.set("wrapAndUnwrapSol", "false");
      if (!params.has("slippageBps")) params.set("slippageBps", "rtse");
    }
    url.search = params.toString();
    const { budget = { remaining: 2, deadline: Infinity }, optional = false, diagnostic = false, indicative = false, shareOrder = false } = context;
    const deadline = Math.min(now() + jupiterGetDeadlineMs, budget.deadline);
    const timeout = AbortSignal.timeout(Math.max(0, deadline - now()));
    const signal = budget.signal ? AbortSignal.any([budget.signal, timeout]) : timeout;
    let result: OrderResult = { kind: "timeout" };
    let attempts = 0;
    for (let admissions = 0; admissions < 50 && budget.remaining > 0 && now() < deadline && !signal.aborted;) {
      result = await subscribe(url, key, signal, taker === undefined || shareOrder, optional || diagnostic || indicative);
      // Local admission deferrals have no HTTP status and never hit Jupiter.
      const deferred = result.kind === "rate-limited" && result.status === undefined;
      if (!deferred) {
        budget.remaining--;
        attempts++;
      }
      // A real 429 is surfaced with its provider deadline; retry requires a
      // new user action rather than another automatic upstream request.
      if (result.kind === "rate-limited" && result.status === 429) return result;
      if (result.kind === "coordination-failure") return result;
      admissions++;
      if (!("retryAt" in result) || result.retryAt === undefined || optional && !deferred || attempts >= 2) return result;
      const retryAt = Math.max(result.retryAt, now() + (deferred ? 25 : 250 * 2 ** (attempts - 1))) + jitter();
      result = { ...result, retryAt };
      // Sleep only for short waits and leave time for another network attempt.
      if (retryAt + 350 >= deadline || budget.remaining === 0) return result;
      await delay(Math.max(0, retryAt - now()), signal).catch(() => {});
    }
    return result.kind === "timeout" && !budget.signal?.aborted ? { ...result, retryAt: now() + 450 } : result;
  };
}

export function createJupiterQuoteTransport(options?: Parameters<typeof createOrderGet>[0]) {
  const get = createOrderGet(options);
  // Extra caller properties or arguments cannot turn a public quote into an order.
  return (request: JupiterQuoteRequest, signal?: AbortSignal, optional = false, options?: OrderOptions) =>
    get(request, undefined, options, { optional, indicative: true, budget: { remaining: optional ? 1 : 2, deadline: Infinity, signal } });
}

// Only server-side diagnostic and canary readers supply a taker.
export function createJupiterDiagnosticOrderGet(taker: string, options?: Parameters<typeof createOrderGet>[0]) {
  const wallet = address(taker);
  const get = createOrderGet(options);
  return (request: JupiterQuoteRequest, withTaker: boolean, order?: "metis" | "jupiterz" | OrderOptions, context?: GetContext) =>
    get(request, withTaker ? wallet : undefined, order, context);
}
