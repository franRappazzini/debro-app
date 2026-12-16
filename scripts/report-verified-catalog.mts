import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { verifiedCatalog } from "../lib/market-data/verified-catalog.mts";

export function verifiedCatalogParityReport() {
  const before = new Map(verifiedAssets.map(asset => [asset.mint, asset]));
  const columns = [
    "network", "mint", "assetId", "ticker", "issuerId", "tokenIsin", "underlyingIsin",
    "runtimeBefore", "runtimeAfter", "issuerCandidate", "issuerStatus", "issuerSources",
  ];
  const rows = verifiedCatalog.map(asset => {
    const current = before.get(asset.mint);
    if (!current) throw new Error("Verified catalog mint absent from active registry");
    return [
      asset.network, asset.mint, asset.assetId, asset.symbol, asset.issuerId, asset.tokenIsin, asset.underlyingIsin,
      current.classification, current.classification, asset.classification, asset.classificationStatus,
      asset.classificationSources.join(","),
    ].join("\t");
  });
  return [columns.join("\t"), ...rows].join("\n") + "\n";
}

if (import.meta.main) process.stdout.write(verifiedCatalogParityReport());
