import type { Identity } from "../auth/identity.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { createRequestLimit, privateHeaders } from "../portfolio/api.mts";
import { walletNetworks } from "../portfolio/networks.mts";
import { u64 } from "./amounts.mts";
import { createJupiterQuoteLoader } from "./jupiter-quote.mts";

const mainnetUsdc = walletNetworks.mainnet.usdcMint;
// This snapshot is verified against issuer Mainnet identities and Mainnet mint accounts.
const mainnetAssetsById = new Map(verifiedAssets.map(asset => [asset.assetId, asset]));

export function parseXStockQuoteRequest(params: URLSearchParams) {
  const assetId = params.get("assetId");
  const direction = params.get("direction");
  const inputAtoms = params.get("inputAtoms");
  if (params.size !== 3 || !assetId || !inputAtoms || (direction !== "buy" && direction !== "sell")) {
    throw new Error("invalid-quote-request");
  }
  const asset = mainnetAssetsById.get(assetId);
  if (!asset || asset.mint === mainnetUsdc || asset.mint === walletNetworks.devnet.usdcMint || !u64(inputAtoms)) {
    throw new Error("invalid-quote-request");
  }
  const [inputMint, outputMint] = direction === "buy" ? [mainnetUsdc, asset.mint] : [asset.mint, mainnetUsdc];
  return { assetId, direction, inputMint, outputMint, inputAtoms };
}

export function createXStockQuoteHandler({
  verify,
  load = createJupiterQuoteLoader(),
  allow = createRequestLimit(),
  now = Date.now,
}: {
  verify: (token: string | undefined) => Promise<Identity | null>;
  load?: ReturnType<typeof createJupiterQuoteLoader>;
  allow?: (userId: string) => boolean;
  now?: () => number;
}) {
  return async (request: Request, cookieToken?: string) => {
    const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const authorization = request.headers.get("authorization");
    const token = authorization === null ? cookieToken : /^Bearer ([^\s]+)$/u.exec(authorization)?.[1];
    try {
      const identity = await verify(token);
      if (!identity || identity.expiresAt * 1_000 <= now()) return json({ error: "unauthorized" }, 401);
      if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
      let params;
      try {
        params = parseXStockQuoteRequest(new URL(request.url).searchParams);
      } catch {
        return json({ error: "invalid_request" }, 400);
      }

      const result = await load(params);
      if (identity.expiresAt * 1_000 <= now()) return json({ error: "unauthorized" }, 401);
      switch (result.kind) {
        case "quote":
          return json({ network: "solana-mainnet", assetId: params.assetId, direction: params.direction, ...result.quote }, 200);
        case "no-route":
          return json({ error: "quote_unavailable" }, 422);
        case "rate-limited":
          return json({ error: "rate_limited" }, 429);
        case "malformed-response":
          return json({ error: "quote_service_unavailable" }, 502);
        case "timeout":
          return json({ error: "quote_service_unavailable" }, 504);
        default:
          return json({ error: "quote_service_unavailable" }, 503);
      }
    } catch {
      return json({ error: "quote_service_unavailable" }, 503);
    }
  };
}
