import { createSolanaRpcFromTransport, isAddress, type RpcTransport } from "@solana/kit";
import { createIdentityVerifier } from "../auth/identity.mts";
import { createCanaryPortfolioLoader, createPortfolioHandler, createRequestLimit, privateHeaders } from "./api.mts";
import { createPortfolioReader } from "./holdings.mts";
import { mainnetPortfolioCatalog } from "./mainnet-catalog.mts";
import { walletNetworks } from "./networks.mts";
import { createWalletResolver } from "./wallets.mts";
import { developmentPrivyOptions, type readDevelopmentMainnetConfiguration } from "./development-mainnet.mts";

type Configuration = Extract<ReturnType<typeof readDevelopmentMainnetConfiguration>, { status: "ready" }>;

// Restrict transport to reads used by the holdings path and to the pinned URL.
export function createDevelopmentReadRpc(rpcUrl: string, fetcher = fetch) {
  const methods = new Set(["getGenesisHash", "getBalance", "getAccountInfo", "getTokenAccountsByOwner", "getMultipleAccounts"]);
  return createPinnedDevelopmentRpc(rpcUrl, method => methods.has(method), fetcher);
}

export function createPinnedDevelopmentRpc(rpcUrl: string, permits: (method: string) => boolean, fetcher = fetch) {
  const transport: RpcTransport = async ({ payload, signal }) => {
    if (!payload || typeof payload !== "object" || !("method" in payload) ||
        typeof payload.method !== "string" || !permits(payload.method)) throw new Error("unsupported-development-rpc-method");
    const response = await fetcher(rpcUrl, { method: "POST", cache: "no-store", redirect: "error", signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    if (!response.ok) throw new Error("development-rpc-unavailable");
    // Preserve large integer wire quantities before the RPC response transformer.
    return JSON.parse(await response.text(), (_key: string, value: unknown, context?: { source?: string }) => {
      const source = context?.source;
      return typeof value === "number" && !Number.isSafeInteger(value) && source && /^-?\d+$/u.test(source)
        ? BigInt(source) : value;
    });
  };
  return createSolanaRpcFromTransport(transport);
}

export function createDevelopmentPortfolioHandler(config: Configuration, {
  verify = createIdentityVerifier(developmentPrivyOptions(config)),
  resolve = createWalletResolver(developmentPrivyOptions(config)),
  rpc = createDevelopmentReadRpc(config.rpcUrl), now = Date.now,
} = {}) {
  if (typeof window !== "undefined") throw new Error("development-portfolio-server-only");
  const read = createPortfolioReader(rpc, walletNetworks.mainnet);
  const allow = createRequestLimit(now);
  return (request: Request, cookieToken?: string) => {
    const wallet = new URL(request.url).searchParams.get("wallet");
    if (wallet !== null && !isAddress(wallet)) {
      return Response.json({ error: "invalid_request" }, { status: 400, headers: privateHeaders });
    }
    const loadSelected = createCanaryPortfolioLoader({ resolve, now,
      read: address => read([address], mainnetPortfolioCatalog, undefined, undefined, { abortSignal: request.signal }) });
    const handler = createPortfolioHandler({ verify, allow, now, selectedWallet: wallet ?? undefined,
      load: async userId => wallet === null
        ? { cluster: "mainnet", walletCount: (await resolve(userId)).length, positions: [], fetchedAt: now(),
          status: "fresh", fundsStatus: "unavailable", positionsStatus: "unavailable" }
        : loadSelected(userId, wallet),
    });
    return handler(request, cookieToken);
  };
}
