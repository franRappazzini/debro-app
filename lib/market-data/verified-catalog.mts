import { isAddress } from "@solana/kit";
import type { AssetClass } from "./contract.mts";
import { validIsin, type ReviewedRecord } from "./registry-review.mts";
import identities from "./verified-assets.snapshot.json" with { type: "json" };
import issuerEvidence from "./issuer-classification.snapshot.json" with { type: "json" };

const catalogNetwork = "solana-mainnet";
type CatalogIdentity = Pick<ReviewedRecord,
  "assetId" | "symbol" | "name" | "mint" | "issuerId" | "tokenIsin" |
  "underlyingSymbol" | "underlyingIsin" | "identitySource" | "verifiedAt" | "decimals" | "tokenProgram">;

export type IssuerClassificationEvidence = {
  readonly network: string;
  readonly mint: string;
  readonly tokenIsin: string;
  readonly underlyingIsin: string;
  readonly classification: string;
  readonly source: string;
};

export type VerifiedCatalogAsset = Readonly<CatalogIdentity> & {
  readonly network: typeof catalogNetwork;
  readonly admission: "verified-registry";
  readonly classification: AssetClass;
  readonly classificationStatus: "verified" | "missing" | "conflicting";
  readonly classificationSources: readonly string[];
};

function compare(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Offline projection of existing admission. Additional evidence can only describe an admitted mint. */
export function buildVerifiedCatalog(
  registry: readonly CatalogIdentity[],
  evidence: readonly IssuerClassificationEvidence[],
): readonly VerifiedCatalogAsset[] {
  const byMint = new Map<string, IssuerClassificationEvidence[]>();
  for (const record of evidence) {
    if (record.network !== catalogNetwork) continue;
    const rows = byMint.get(record.mint);
    if (rows) rows.push(record);
    else byMint.set(record.mint, [record]);
  }

  const assetIds = new Set<string>();
  const mints = new Set<string>();
  return registry.map(({
    assetId, symbol, name, mint, issuerId, tokenIsin, underlyingSymbol, underlyingIsin,
    identitySource, verifiedAt, decimals, tokenProgram,
  }): VerifiedCatalogAsset => {
    if (!isAddress(mint) || mints.has(mint) || assetIds.has(assetId)) {
      throw new Error("Invalid mint or duplicate verified catalog identity");
    }
    mints.add(mint);
    assetIds.add(assetId);

    const rows = byMint.get(mint) ?? [];
    const classes = new Set(rows.map(row => row.classification));
    const sources = [...new Set(rows.map(row => row.source).filter(Boolean))].sort(compare);
    const [candidate] = classes;
    const verified = classes.size === 1 && (candidate === "stock" || candidate === "etf") &&
      validIsin(tokenIsin) && validIsin(underlyingIsin) &&
      rows.every(row => row.tokenIsin === tokenIsin && row.underlyingIsin === underlyingIsin && row.source.trim());
    return {
      network: catalogNetwork, assetId, symbol, name, mint, issuerId, tokenIsin, underlyingSymbol, underlyingIsin,
      identitySource, verifiedAt, decimals, tokenProgram, admission: "verified-registry",
      classification: verified ? candidate : "unknown",
      classificationStatus: verified ? "verified" : rows.length === 0 ? "missing" : "conflicting",
      classificationSources: sources,
    };
  }).sort((left, right) => compare(left.assetId, right.assetId));
}

// Deliberately inactive in the web runtime pending separate cutover and class parity review.
export const verifiedCatalog = buildVerifiedCatalog(identities, issuerEvidence);
