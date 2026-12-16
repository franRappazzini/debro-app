import { isAddress } from "@solana/kit";
import type { Identity } from "../auth/identity.mts";
import type { createJupiterMarketAdapters } from "../market-data/jupiter/adapter.mts";
import { exactJupiterIndicativeValue } from "../market-data/jupiter/valuation.mts";
import { marketObservationPolicies, type MarketObservation } from "../market-data/observation-cache.mts";
import type { JupiterPrice } from "../market-data/jupiter/records.mts";
import { verifiedCatalog } from "../market-data/verified-catalog.mts";
import type { Asset } from "../xstocks/catalog.mts";
import type { MintAmountEvidence } from "../xstocks/mint-amounts.mts";
import { createPortfolioHandler, createRequestLimit } from "./api.mts";
import { createPortfolioReader, type JupiterPortfolioValue } from "./holdings.mts";
import { walletNetworks } from "./networks.mts";

const catalog = {
  cluster: "mainnet",
  status: "fresh",
  assets: verifiedCatalog.map((asset): Asset => ({
    id: asset.assetId, issuerId: asset.issuerId, ticker: asset.symbol, name: asset.name, underlying: asset.underlyingSymbol,
    exchange: null, type: asset.classification === "unknown" ? null : asset.classification,
    logo: null, priceUsd: null, change: null, tokenIsin: asset.tokenIsin, underlyingIsin: asset.underlyingIsin,
    description: "", mint: asset.mint, decimals: asset.decimals, tokenProgram: asset.tokenProgram,
    verification: "verified", halted: false,
  })),
} as const;

type PriceBasis = NonNullable<Parameters<typeof exactJupiterIndicativeValue>[0]["basis"]>;

function exactDecimal({ numerator, denominator }: NonNullable<ReturnType<typeof exactJupiterIndicativeValue>>) {
  const whole = String(numerator / denominator);
  let remainder = numerator % denominator;
  if (remainder === BigInt(0)) return whole;
  let fractional = "";
  while (remainder !== BigInt(0)) {
    remainder *= BigInt(10);
    fractional += String(remainder / denominator);
    remainder %= denominator;
  }
  return `${whole}.${fractional}`;
}

/** Offline callers inject the shared market reader, real authorization adapter and fixture RPC. */
export function createJupiterPortfolioHandler({ verify, resolve, rpc, price, priceBasis, now = Date.now }: {
  verify: (token: string | undefined) => Promise<Identity | null>;
  resolve: (userId: string) => Promise<string[]>;
  rpc: NonNullable<Parameters<typeof createPortfolioReader>[0]>;
  price: ReturnType<typeof createJupiterMarketAdapters>["price"];
  priceBasis?: (price: MarketObservation<JupiterPrice>) => PriceBasis | null;
  now?: () => number;
}) {
  const read = createPortfolioReader(rpc, walletNetworks.mainnet);
  const allow = createRequestLimit(now);
  return (request: Request, cookieToken?: string) => {
    const params = new URL(request.url).searchParams;
    const wallet = params.get("wallet") ?? undefined;
    const minSlot = params.get("minSlot") ?? undefined;
    const assetId = params.get("asset") ?? undefined;
    const { signal } = request;
    const handler = createPortfolioHandler({ verify, allow, selectedWallet: wallet, minSlot, assetId, now, load: async userId => {
      signal.throwIfAborted();
      const associatedWallets = await resolve(userId);
      const associationVerifiedAt = now();
      signal.throwIfAborted();
      if (wallet === undefined) return { cluster: "mainnet", status: "fresh", fetchedAt: associationVerifiedAt,
        walletCount: associatedWallets.length, associatedWallets, associationVerifiedAt, positions: [],
        fundsStatus: "unavailable", positionsStatus: "unavailable", jupiterValuations: {} };
      if (!isAddress(wallet) || !associatedWallets.includes(wallet)) throw new Error("wallet-not-associated");
      const scoped = assetId === undefined ? undefined : catalog.assets.find(asset => asset.id === assetId);
      if (assetId !== undefined && !scoped?.mint) throw new Error("unsupported-asset");
      const evidence = new Map<string, MintAmountEvidence>();
      const snapshot = await read([wallet], catalog, minSlot === undefined ? undefined : BigInt(minSlot), scoped?.mint ?? undefined, {
        abortSignal: signal,
        onMintEvidence: mint => evidence.set(mint.mint, mint),
      });

      const jupiterValuations: Record<string, JupiterPortfolioValue> = {};
      if (snapshot.positionsStatus === "fresh" && snapshot.positions.length) {
        const mints = snapshot.positions.map(position => position.asset.mint!);
        // The cache sees only public exact mints. Holdings and basis checks remain request-local.
        const quotes = await price(mints, signal).catch(() => []);
        signal.throwIfAborted();
        const priced = new Map(quotes.flatMap(row => row.status === "fresh" ? [[row.mint, row.observation] as const] : []));
        const assessedAt = now();
        for (const position of snapshot.positions) {
          const mint = position.asset.mint!;
          const observation = priced.get(mint);
          const quantity = evidence.get(mint);
          if (!observation || !quantity) continue;
          let basis;
          try {
            basis = priceBasis?.(observation);
          } catch {
            continue;
          }
          if (!basis) continue;
          const validUntil = Math.min(quantity.validUntil, basis.validUntil,
            observation.retrievedAt + marketObservationPolicies.price.freshMs,
            basis.observedAt + marketObservationPolicies.price.freshMs);
          if (assessedAt >= validUntil) continue;
          const value = exactJupiterIndicativeValue({ price: observation, atoms: position.rawAmount,
            quantityEvidence: quantity, basis, now: assessedAt });
          if (value) jupiterValuations[mint] = { atoms: position.rawAmount, multiplier: quantity.multiplier,
            priceUsd: basis.kind === "raw" && quantity.multiplier !== 1 ? null : observation.value.usdPrice,
            valueUsd: exactDecimal(value), validUntil };
        }
      }
      return { ...snapshot, associatedWallets, associationVerifiedAt, jupiterValuations };
    } });
    return handler(request, cookieToken);
  };
}
