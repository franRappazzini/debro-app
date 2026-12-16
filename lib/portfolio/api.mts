import type { Identity } from "../auth/identity.mts";
import { RateLimited } from "../market-data/coingecko/client.mts";
import type { Portfolio } from "./holdings.mts";

export const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie, Authorization" };
// A bounded per-instance abuse guard, not a distributed quota or authorization cache.
export function createRequestLimit(now = Date.now, maxRequests = 12) {
  const windows = new Map<string, { until: number; count: number }>();
  return (userId: string) => {
    for (const [key, window] of windows) if (window.until <= now()) windows.delete(key);
    let window = windows.get(userId);
    if (!window) {
      if (windows.size >= 5_000) return false;
      window = { until: now() + 60_000, count: 0 }; windows.set(userId, window);
    }
    return ++window.count <= maxRequests;
  };
}
export function createPortfolioHandler({ verify, load, allow = createRequestLimit(), now = Date.now, selectedWallet, minSlot, assetId }: {
  verify: (token: string | undefined) => Promise<Identity | null>;
  load: (userId: string) => Promise<Portfolio>;
  selectedWallet?: string;
  minSlot?: string;
  assetId?: string;
  allow?: (userId: string) => boolean; now?: () => number;
}) {
  return async (request: Request, cookieToken?: string) => {
    const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
    const authorization = request.headers.get("authorization");
    const token = authorization !== null ? /^Bearer ([^\s]+)$/u.exec(authorization)?.[1] : cookieToken;
    try {
      const identity = await verify(token);
      if (!identity || identity.expiresAt * 1_000 <= now()) return json({ error: "unauthorized" }, 401);
      const expectedSearch = selectedWallet === undefined ? "" : `?wallet=${encodeURIComponent(selectedWallet)}${minSlot === undefined ? "" : `&minSlot=${minSlot}`}${assetId === undefined ? "" : `&asset=${encodeURIComponent(assetId)}`}`;
      if (minSlot !== undefined && (!selectedWallet || !/^(0|[1-9]\d{0,19})$/u.test(minSlot) || BigInt(minSlot) > BigInt("18446744073709551615"))) return json({ error: "invalid_request" }, 400);
      if (assetId !== undefined && (!selectedWallet || minSlot === undefined || !/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(assetId))) return json({ error: "invalid_request" }, 400);
      if (new URL(request.url).search !== expectedSearch || request.headers.get("content-length") && request.headers.get("content-length") !== "0") return json({ error: "invalid_request" }, 400);
      if (!allow(identity.userId)) return Response.json({ error: "rate_limited" }, { status: 429, headers: { ...privateHeaders, "Retry-After": "60" } });
      const result = await load(identity.userId);
      if (identity.expiresAt * 1_000 <= now()) return json({ error: "unauthorized" }, 401);
      return json(result, 200);
    } catch (error) {
      if (error instanceof RateLimited) return Response.json({ error: "rate_limited" }, {
        status: 429, headers: { ...privateHeaders, "Retry-After": error.retryAfter ?? "60" },
      });
      // Never return provider errors, credentials, addresses or partial balances.
      return json({ error: "portfolio_unavailable" }, 503);
    }
  };
}

// Identity has already been verified. Preserve freshly verified association even if RPC fails.
export function createAssociatedPortfolioLoader({ resolve, catalog, read, now = Date.now }: {
  resolve: (userId: string) => Promise<string[]>;
  catalog: () => Promise<import("../xstocks/catalog.mts").Catalog | null>;
  read: (wallets: readonly string[], catalog: import("../xstocks/catalog.mts").Catalog | null) => Promise<Portfolio>;
  now?: () => number;
}) {
  return async (userId: string): Promise<Portfolio> => {
    const wallets = await resolve(userId);
    const associationVerifiedAt = now();
    try {
      const result = await read(wallets, await catalog().catch(() => null));
      return { ...result, associatedWallets: wallets, associationVerifiedAt, fundsStatus: "fresh" };
    } catch {
      return { cluster: "devnet", walletCount: wallets.length, associatedWallets: wallets, associationVerifiedAt, fundsStatus: "unavailable", positionsStatus: "unavailable", positions: [], status: "fresh", fetchedAt: now() };
    }
  };
}

/** Read the selected wallet only after checking its current Privy association. */
export function createCanaryPortfolioLoader({ resolve, read, now = Date.now }: {
  resolve: (userId: string) => Promise<string[]>;
  read: (wallet: string, minSlot?: bigint, scopeMint?: string) => Promise<Portfolio>; now?: () => number;
}) {
  return async (userId: string, wallet: string, minSlot?: bigint, scopeMint?: string): Promise<Portfolio> => {
    const associatedWallets = await resolve(userId);
    const associationVerifiedAt = now();
    if (!associatedWallets.includes(wallet)) throw new Error("wallet-not-associated");
    try {
      const result = await read(wallet, minSlot, scopeMint);
      return { ...result, associatedWallets, associationVerifiedAt };
    } catch (error) {
      if (error instanceof RateLimited) throw error;
      return { cluster: "mainnet", walletCount: 1, associatedWallets, associationVerifiedAt,
        fetchedAt: now(), status: "fresh", fundsStatus: "unavailable", positionsStatus: "unavailable", positions: [] };
    }
  };
}
