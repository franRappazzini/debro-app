import { isAddress } from "@solana/kit";
import { sessionCacheScope, type Identity } from "../auth/identity.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { RateLimited } from "../market-data/coingecko/client.mts";
import type { WalletPnlSnapshot } from "./coingecko-pnl.mts";
import { createRequestLimit, privateHeaders } from "./api.mts";

/**
 * Authenticated, wallet-scoped P&L read. The response contains only exact
 * verified xStock mints; wallet-wide provider totals (which include unrelated
 * crypto) never leave this boundary.
 */
export function createWalletPnlHandler({ verify, runtime, enabled, read, now = Date.now, allow = createRequestLimit(now) }: {
  verify: (token: string | undefined) => Promise<Identity | null>;
  runtime: () => Promise<{ resolveWallets: (userId: string) => Promise<readonly string[]> } | null>;
  enabled: () => boolean;
  read: (wallet: string) => Promise<WalletPnlSnapshot>;
  now?: () => number;
  allow?: (userId: string) => boolean;
}) {
  const byMint = new Map(verifiedAssets.map(asset => [asset.mint, asset]));
  return async (request: Request, cookieToken?: string): Promise<Response> => {
    const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
    if (!enabled()) return json({ error: "unavailable" }, 404);
    const url = new URL(request.url);
    const wallets = url.searchParams.getAll("wallet");
    if (wallets.length !== 1 || [...url.searchParams.keys()].some(key => key !== "wallet") || !isAddress(wallets[0])) {
      return json({ error: "invalid_request" }, 400);
    }
    const wallet = wallets[0];
    const authorization = request.headers.get("authorization");
    const token = authorization !== null ? /^Bearer ([^\s]+)$/u.exec(authorization)?.[1] : cookieToken;
    if (!token) return json({ error: "unauthorized" }, 401);
    try {
      const identity = await verify(token);
      const expired = () => !identity || identity.expiresAt * 1000 <= now();
      if (!identity?.sessionId || !identity.userId || !Number.isSafeInteger(identity.expiresAt) || expired() ||
          request.headers.get("X-DeBro-Session-Scope") !== sessionCacheScope(identity)) {
        return json({ error: "unauthorized" }, 401);
      }
      if (!allow(identity.userId)) return Response.json({ error: "rate_limited" }, { status: 429, headers: { ...privateHeaders, "Retry-After": "60" } });
      const service = await runtime();
      if (!service) return json({ error: "pnl_unavailable" }, 503);
      const associated = await service.resolveWallets(identity.userId);
      if (expired()) return json({ error: "unauthorized" }, 401);
      if (!associated.includes(wallet)) return json({ error: "wallet_unavailable" }, 409);
      const snapshot = await read(wallet);
      if (expired()) return json({ error: "unauthorized" }, 401);
      if (snapshot.wallet !== wallet || !Number.isSafeInteger(snapshot.retrievedAt) || snapshot.retrievedAt <= 0) throw new Error("invalid-pnl-snapshot");
      let complete = true;
      const tokens: WalletPnlSnapshot["tokens"] = [];
      for (const item of snapshot.tokens) {
        const asset = byMint.get(item.mint);
        if (!asset) continue;
        // An xStock mint with a different precision is not the verified asset.
        if (asset.decimals !== item.decimals) { complete = false; continue; }
        tokens.push(item);
      }
      return json({ retrievedAt: snapshot.retrievedAt, complete, tokens }, 200);
    } catch (error) {
      if (error instanceof RateLimited) {
        return Response.json({ error: "rate_limited" }, {
          status: 429, headers: { ...privateHeaders, "Retry-After": error.retryAfter ?? "60" },
        });
      }
      return json({ error: "pnl_unavailable" }, 503);
    }
  };
}
