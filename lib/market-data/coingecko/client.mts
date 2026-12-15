export class RateLimited extends Error {
  readonly retryAfter: string | null;
  constructor(retryAfter: string | null) { super("market_data_rate_limited"); this.retryAfter = retryAfter; }
}

const base = "https://pro-api.coingecko.com/api/v3";
const cooldowns = new WeakMap<typeof fetch, Map<string, number>>();

function logUpstream(detail: Record<string, unknown>) {
  console.info(JSON.stringify({ event: "coingecko_upstream", ...detail }));
}

export function retryAfterDeadline(value: string | null, now: number) {
  const deadline = value && /^\d+$/u.test(value) ? now + Number(value) * 1000 : Date.parse(value ?? "");
  return Number.isFinite(deadline) ? Math.max(now + 1000, deadline) : now + 60_000;
}

export async function cgGet(path: string, fetcher: typeof fetch = fetch, now = Date.now): Promise<unknown> {
  const environment = process.env.DEBRO_ENVIRONMENT === "gecko-mainnet" ? "canary" : "default";
  const keyName = environment === "canary" ? "DEBRO_CANARY_COINGECKO_API_KEY" : "COINGECKO_API_KEY";
  const key = environment === "canary" ? process.env.DEBRO_CANARY_COINGECKO_API_KEY : process.env.COINGECKO_API_KEY;
  const endpoint = path.split("?")[0].slice(0, 80);
  if (!key) {
    logUpstream({ outcome: "missing_configuration", environment, keyName, endpoint });
    throw new Error("market_data_unavailable");
  }
  let limits = cooldowns.get(fetcher);
  if (!limits) { limits = new Map(); cooldowns.set(fetcher, limits); }
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = (limits.get(environment) ?? 0) - now();
    if (remaining > 0) throw new RateLimited(String(Math.ceil(remaining / 1000)));
    let response: Response;
    try {
      response = await fetcher(`${base}${path}`, { method: "GET", headers: { "x-cg-pro-api-key": key, Accept: "application/json" },
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
    } catch {
      if (attempt === 0) continue;
      throw new Error("market_data_unavailable");
    }
    if (response.status === 429) {
      const time = now();
      const until = Math.max(limits.get(environment) ?? 0, retryAfterDeadline(response.headers.get("retry-after"), time));
      limits.set(environment, until);
      logUpstream({ outcome: "rate_limited", environment, status: 429, endpoint });
      throw new RateLimited(String(Math.ceil((until - time) / 1000)));
    }
    if (response.status >= 500 && response.status <= 599 && attempt === 0) continue;
    if (!response.ok) {
      logUpstream({ outcome: "upstream_error", environment, status: response.status, endpoint });
      throw new Error("market_data_unavailable");
    }
    return response.json();
  }
  logUpstream({ outcome: "upstream_error", environment, endpoint });
  throw new Error("market_data_unavailable");
}
