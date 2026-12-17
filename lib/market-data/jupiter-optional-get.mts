import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { jupiterReadAllowed, developmentJupiterContext, usesJupiterFixtureFetch } from "../transactions/jupiter-preview-policy.mts";
import type { DevelopmentJupiterAccess } from "../transactions/development-jupiter";
import { setTimeout as wait } from "node:timers/promises";
import {
  jupiterGetDeadlineMs,
  readJupiterRateHeaders,
  type createJupiterCoordinator,
} from "../transactions/jupiter-request-coordinator.mts";

const paths = new Set(["/price/v3", "/tokens/v2/search"]);
const transientStatuses = new Set([500, 502, 503, 504]);

export type OptionalMarketGetFailure = {
  kind: "unavailable";
  reason: "rate-limited" | "coordination" | "malformed" | "provider" | "timeout" | "aborted";
  retryAt?: number;
};
type OptionalMarketGetResult<T> = { kind: "ok"; value: T; retrievedAt: number } | OptionalMarketGetFailure;

/**
 * The caller supplies the existing organization-bucket coordinator. This
 * transport never creates a local fallback or uses interactive admission.
 */
export function createJupiterOptionalGet({
  coordinator: suppliedCoordinator,
  development,
  fetcher: suppliedFetch,
  now = Date.now,
  delay = (ms, signal) => wait(ms, undefined, { signal }),
  jitter = () => Math.floor(Math.random() * 80),
}: {
  coordinator: ReturnType<typeof createJupiterCoordinator>;
  development?: DevelopmentJupiterAccess;
  fetcher?: typeof fetch;
  now?: () => number;
  delay?: (ms: number, signal: AbortSignal) => Promise<void>;
  jitter?: () => number;
}) {
  const fixture = usesJupiterFixtureFetch(suppliedFetch);
  const fetcher = suppliedFetch ?? fetch;
  const coordinator = development?.coordinator ?? suppliedCoordinator;
  const mayDispatch = () => development
    ? development.use === "market" && Boolean(developmentJupiterContext(env, "market")) && development.allowsDispatch()
    : jupiterReadAllowed(env, fixture);

  async function attempt<T>(
    url: URL,
    headers: HeadersInit,
    signal: AbortSignal,
    parse: (response: Response) => Promise<T>,
  ): Promise<OptionalMarketGetResult<T>> {
    if (!mayDispatch()) return { kind: "unavailable", reason: "coordination" };
    const id = randomUUID();
    try {
      const deferral = await coordinator.acquire(id, true, signal);
      if (deferral) return { kind: "unavailable", reason: "rate-limited", retryAt: deferral.retryAt };
    } catch {
      return { kind: "unavailable", reason: "coordination" };
    }

    let response: Response | undefined;
    let retrievedAt: number | undefined;
    let dispatched = false;
    let result: OptionalMarketGetResult<T>;
    try {
      signal.throwIfAborted();
      if (!mayDispatch()) throw new Error("jupiter-deployment-held");
      dispatched = true;
      response = await fetcher(url, { method: "GET", headers: development ? { "x-api-key": development.apiKey } : headers,
        signal, redirect: "error", cache: "no-store" });
      retrievedAt = now();
      if (response.status === 200) {
        try {
          result = { kind: "ok", value: await parse(response), retrievedAt };
        } catch {
          result = { kind: "unavailable", reason: "malformed" };
        }
      } else {
        const { retryAt, resetAt } = readJupiterRateHeaders(response.headers, retrievedAt, response.status);
        if (response.status === 429) {
          result = { kind: "unavailable", reason: "rate-limited",
            retryAt: Math.max(retrievedAt + 25, retryAt ?? 0, resetAt ?? 0, retryAt === null && resetAt === null ? retrievedAt + 1000 : 0) };
        } else {
          result = { kind: "unavailable", reason: "provider",
            ...(transientStatuses.has(response.status) && { retryAt: retryAt ?? retrievedAt }) };
        }
      }
    } catch {
      result = !mayDispatch() && !dispatched ? { kind: "unavailable", reason: "coordination" }
        : { kind: "unavailable", reason: "provider", retryAt: now() };
    } finally {
      if (response?.body) void response.body.cancel().catch(() => {});
    }

    // A lost release acknowledgement can conceal a cooldown. Retry only the
    // same idempotent release, and keep the GET result unavailable if it fails.
    for (let retry = 0; retry < 3; retry++) {
      try {
        await coordinator.release(id, response?.status, response?.headers, retrievedAt, dispatched);
        return result;
      } catch {
        if (retry < 2) await wait(50);
      }
    }
    return { kind: "unavailable", reason: "coordination" };
  }

  return async function optionalGet<T>(url: URL, headers: HeadersInit, caller: AbortSignal,
    parse: (response: Response) => Promise<T>): Promise<OptionalMarketGetResult<T>> {
    if (caller.aborted) return { kind: "unavailable", reason: "aborted" };
    if (!mayDispatch()) return { kind: "unavailable", reason: "coordination" };
    if (url.origin !== "https://api.jup.ag" || url.username || url.password || url.hash || !paths.has(url.pathname)) {
      return { kind: "unavailable", reason: "provider" };
    }

    const deadline = now() + jupiterGetDeadlineMs;
    const signal = AbortSignal.any([caller, AbortSignal.timeout(jupiterGetDeadlineMs)]);
    const abortResult = (): OptionalMarketGetFailure => ({
      kind: "unavailable", reason: caller.aborted ? "aborted" : "timeout",
    });
    const stopped = Promise.withResolvers<OptionalMarketGetFailure>();
    const finish = () => stopped.resolve(abortResult());
    signal.addEventListener("abort", finish, { once: true });
    try {
      const run = async () => {
        const first = await attempt(url, headers, signal, parse);
        if (signal.aborted) return abortResult();
        if (first.kind === "ok" || first.reason !== "provider" || first.retryAt === undefined) return first;
        const retryAt = Math.max(first.retryAt, now() + 250) + jitter();
        if (retryAt + 350 >= deadline) return { ...first, retryAt };
        try {
          await delay(Math.max(0, retryAt - now()), signal);
        } catch {
          return signal.aborted ? abortResult() : first;
        }
        if (signal.aborted) return abortResult();
        return now() + 350 < deadline ? attempt(url, headers, signal, parse) : first;
      };
      return await Promise.race([run(), stopped.promise]);
    } finally {
      signal.removeEventListener("abort", finish);
    }
  };
}
