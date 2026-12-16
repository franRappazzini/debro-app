import { isAddress } from "@solana/kit";
import { sessionCacheScope, type Identity } from "../auth/identity.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { createRequestLimit, privateHeaders } from "../portfolio/api.mts";
import { parseHistoryCursor, type InvestmentHistoryPage } from "./investment-history.mts";

export function createInvestmentHistoryHandler({ verify, runtime, enabled, now = Date.now, allow = createRequestLimit(now, 30) }: {
  verify: (token: string | undefined) => Promise<Identity | null>;
  runtime: () => Promise<{
    resolveWallets: (userId: string) => Promise<readonly string[]>;
    storage: { investmentHistory: (owner: { userId: string; wallet: string }, mint: string | null,
      before: ReturnType<typeof parseHistoryCursor>) => Promise<InvestmentHistoryPage> };
  } | null>;
  enabled: () => boolean;
  now?: () => number;
  allow?: (userId: string) => boolean;
}) {
  return async (request: Request, token: string | undefined) => {
    const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
    if (!enabled()) return json({ error: "unavailable" }, 404);
    if (!token) return json({ error: "unauthorized" }, 401);
    const params = new URL(request.url).searchParams;
    const wallet = params.get("wallet");
    const assetId = params.get("asset");
    const asset = assetId === null ? null : verifiedAssets.find(asset => asset.assetId === assetId);
    const cursor = params.get("before");
    const before = cursor === null ? null : parseHistoryCursor(cursor);
    if (!wallet || !isAddress(wallet) || asset === undefined || (cursor !== null && !before)) {
      return json({ error: "invalid_request" }, 400);
    }
    try {
      const identity = await verify(token);
      const expired = () => !identity || identity.expiresAt * 1000 <= now();
      if (!identity?.sessionId || !identity.userId || !Number.isSafeInteger(identity.expiresAt) || expired() ||
          request.headers.get("X-DeBro-Session-Scope") !== sessionCacheScope(identity)) {
        return json({ error: "unauthorized" }, 401);
      }
      if (!allow(identity.userId)) {
        return Response.json({ error: "rate_limited" }, { status: 429, headers: { ...privateHeaders, "Retry-After": "60" } });
      }
      const service = await runtime();
      if (!service) return json({ error: "history_unavailable" }, 503);
      const wallets = await service.resolveWallets(identity.userId);
      if (expired()) return json({ error: "unauthorized" }, 401);
      if (!wallets.includes(wallet)) return json({ error: "wallet_unavailable" }, 409);
      const history = await service.storage.investmentHistory({ userId: identity.userId, wallet }, asset?.mint ?? null, before);
      return expired() ? json({ error: "unauthorized" }, 401) : json(history, 200);
    } catch {
      return json({ error: "history_unavailable" }, 503);
    }
  };
}
