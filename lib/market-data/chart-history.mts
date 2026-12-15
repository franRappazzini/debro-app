import type { Identity } from "../auth/identity.mts";
import { RateLimited } from "./coingecko/client.mts";
import { createRequestLimit, privateHeaders } from "../portfolio/api.mts";
import { verifiedAssets, type VerifiedAsset } from "./verified-assets.mts";

export const chartDays = [1, 7, 30] as const;
export type ChartDays = (typeof chartDays)[number];
export type ChartPoint = [number, number];
export const maxChartPoints = 1000;

export const chartCacheTtlMs = (days: ChartDays) => (days === 1 ? 60_000 : 300_000);

export function parseChartQuery(params: URLSearchParams) {
  if (params.size !== 2) return null;
  const assetId = params.get("asset");
  const rawDays = params.get("days");
  if (!assetId || !rawDays || !/^(?:1|7|30)$/u.test(rawDays)) return null;
  const asset = verifiedAssets.find((candidate) => candidate.assetId === assetId);
  if (!asset) return null;
  return { asset, days: Number(rawDays) as ChartDays };
}

/**
 * Keep only a bounded, ordered, positive provider series with recent
 * timestamps. Nothing is interpolated or stitched from another asset.
 */
export function normalizeChartResponse(value: unknown, days: ChartDays, now: number): ChartPoint[] | null {
  const raw =
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>).prices : value;
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 5000) return null;
  const points: ChartPoint[] = [];
  let previous = 0;
  for (const item of raw) {
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [at, price] = item;
    if (
      typeof at !== "number" ||
      !Number.isSafeInteger(at) ||
      at <= previous ||
      at <= 0 ||
      at > now + 300_000 ||
      typeof price !== "number" ||
      !Number.isFinite(price) ||
      price <= 0
    )
      return null;
    previous = at;
    points.push([at, price]);
  }
  const earliest = now - (days + 2) * 86_400_000;
  if (points[0][0] < earliest) return null;
  if (points.length <= maxChartPoints) return points;
  return Array.from(
    { length: maxChartPoints },
    (_, index) => points[Math.round((index * (points.length - 1)) / (maxChartPoints - 1))],
  );
}

export function createChartHistoryHandler({
  configured,
  verify,
  fetchChart,
  now = Date.now,
  allow = createRequestLimit(now, 30),
}: {
  configured: () => boolean;
  verify: (token: string | undefined) => Promise<Identity | null>;
  fetchChart: (asset: VerifiedAsset, days: ChartDays, now: number) => Promise<unknown>;
  now?: () => number;
  allow?: (userId: string) => boolean;
}) {
  const cache = new Map<string, { at: number; data: unknown }>();
  const pending = new Map<string, Promise<unknown>>();

  async function read(asset: VerifiedAsset, days: ChartDays) {
    const key = `${asset.assetId}:${days}`;
    const current = cache.get(key);
    if (current && now() - current.at < chartCacheTtlMs(days)) return current.data;
    const pendingKey = pending.get(key);
    if (pendingKey) return pendingKey;
    const request = (async () => {
      const value = await fetchChart(asset, days, now());
      const prices = normalizeChartResponse(value, days, now());
      if (!prices) {
        const raw = value && typeof value === "object" && !Array.isArray(value)
          ? (value as Record<string, unknown>).prices : value;
        const points = Array.isArray(raw) ? raw : [];
        const first = Array.isArray(points[0]) ? points[0] : [];
        const last = Array.isArray(points[points.length - 1]) ? points[points.length - 1] : [];
        // Shape and timestamps only; prices are not logged.
        console.info(JSON.stringify({ event: "chart_history", assetId: asset.assetId, days,
          outcome: "invalid_history", kind: Array.isArray(raw) ? "array" : typeof raw,
          points: points.length, firstAt: typeof first[0] === "number" ? first[0] : null,
          lastAt: typeof last[0] === "number" ? last[0] : null,
          earliest: now() - (days + 2) * 86_400_000 }));
        throw new Error("invalid_history");
      }
      console.info(JSON.stringify({ event: "chart_history", assetId: asset.assetId, days,
        outcome: "ok", points: prices.length }));
      if (cache.size >= 256 && !cache.has(key)) cache.delete(cache.keys().next().value!);
      const data = {
        network: "solana-mainnet",
        assetId: asset.assetId,
        symbol: asset.symbol,
        mint: asset.mint,
        days,
        source: "CoinGecko",
        retrievedAt: now(),
        prices,
      };
      cache.set(key, { at: now(), data });
      return data;
    })().finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  }

  return async (request: Request, token: string | undefined) => {
    const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
    if (!configured()) return json({ error: "authentication_unavailable" }, 503);
    let identity: Identity | null;
    try {
      identity = await verify(token);
    } catch {
      return json({ error: "authentication_unavailable" }, 503);
    }
    if (!token || !identity) return json({ error: "unauthorized" }, 401);
    if (!allow(identity.userId)) {
      return Response.json(
        { error: "rate_limited" },
        { status: 429, headers: { ...privateHeaders, "Retry-After": "60" } },
      );
    }
    const parsed = parseChartQuery(new URL(request.url).searchParams);
    if (!parsed) return json({ error: "invalid_request" }, 400);
    try {
      return json(await read(parsed.asset, parsed.days), 200);
    } catch (error) {
      console.info(JSON.stringify({ event: "chart_history", assetId: parsed.asset.assetId, days: parsed.days,
        outcome: error instanceof RateLimited ? "rate_limited"
          : error instanceof Error && error.message === "invalid_history" ? "invalid_history" : "upstream_unavailable" }));
      if (error instanceof RateLimited) {
        return Response.json(
          { error: "rate_limited" },
          { status: 429, headers: { ...privateHeaders, "Retry-After": error.retryAfter ?? "60" } },
        );
      }
      return json({ error: "history_unavailable" }, 503);
    }
  };
}
