import { verifiedAssets } from "../market-data/verified-assets.mts";
import type { Asset } from "../xstocks/catalog.mts";

export const mainnetPortfolioCatalog = { cluster: "mainnet", status: "fresh", assets: verifiedAssets.map((asset): Asset => ({
  id: asset.assetId, issuerId: asset.assetId, ticker: asset.symbol, name: asset.name, underlying: "",
  exchange: null, type: asset.classification === "unknown" ? null : asset.classification,
  logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: asset.underlyingIsin, description: "",
  mint: asset.mint, decimals: asset.decimals, tokenProgram: asset.tokenProgram, verification: "verified", halted: false,
})) } as const;
