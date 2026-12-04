import { verifiedAssets } from "../market-data/verified-assets.mts";
import type { MainnetPositionPrice } from "./view.mts";
import type { createJupiterQuoteLoader } from "../transactions/jupiter-quote.mts";
import { walletNetworks } from "./networks.mts";

const covered = new Set(["aaplx", "nvdax", "tslax", "spyx", "qqqx"]);
const supported = new Map(verifiedAssets.filter(asset => covered.has(asset.assetId)).map(asset => [asset.mint, asset]));
const refreshMs = 60_000;
const retainMs = 15 * refreshMs;

export function createMainnetPortfolioPrices(load: ReturnType<typeof createJupiterQuoteLoader>, now = Date.now) {
  const cache = new Map<string, { retryAt: number; price?: MainnetPositionPrice }>();
  const inFlight = new Map<string, Promise<MainnetPositionPrice | undefined>>();

  function read(mint: string, decimals: number) {
    const prior = cache.get(mint);
    const usable = prior?.price && now() < prior.price.expiresAt ? prior.price : undefined;
    if (prior && now() < prior.retryAt) return Promise.resolve(usable);
    const existing = inFlight.get(mint);
    if (existing) return existing;
    const pending = (async () => {
      // Quote one unscaled whole token, independently of the customer's position.
      const result = await load({ inputMint: mint, outputMint: walletNetworks.mainnet.usdcMint,
        inputAtoms: String(BigInt(10) ** BigInt(decimals)) }, undefined, true);
      if (result.kind === "quote" && result.quote.inputValueUsd !== undefined) {
        const observedAt = Date.parse(result.quote.retrievedAt);
        const price: MainnetPositionPrice = { source: "jupiter-swap-v2", denomination: "USD", basis: "unscaled-token",
          usdPerBaseToken: result.quote.inputValueUsd, observedAt, freshUntil: observedAt + refreshMs, expiresAt: observedAt + retainMs };
        cache.set(mint, { price, retryAt: price.freshUntil });
        return price;
      }
      cache.set(mint, { price: usable, retryAt: now() + 15_000 });
      return usable && now() < usable.expiresAt ? usable : undefined;
    })().finally(() => inFlight.delete(mint));
    inFlight.set(mint, pending);
    return pending;
  }

  return async (mint: string) => {
    const asset = supported.get(mint);
    return asset ? read(asset.mint, asset.decimals) : undefined;
  };
}
