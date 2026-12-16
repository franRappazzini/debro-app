import snapshot from "./verified-assets.snapshot.json" with { type: "json" };
import rwaSnapshot from "./rwa-mapping.snapshot.json" with { type: "json" };
import type { AssetClass } from "./contract.mts";

// Reviewed official underlying classifications, indexed by ISIN rather than ticker.
const classifications: Readonly<Record<string, { classification: "stock"|"etf"; source: string }>> = {
  US0378331005: { classification: "stock", source: "https://www.apple.com/investor/" },
  US67066G1040: { classification: "stock", source: "https://investor.nvidia.com/" },
  US88160R1014: { classification: "stock", source: "https://ir.tesla.com/" },
  US78462F1030: { classification: "etf", source: "https://www.ssga.com/us/en/intermediary/etfs/state-street-spdr-sp-500-etf-trust-spy" },
  US46090E1038: { classification: "etf", source: "https://www.invesco.com/qqq-etf/en/home.html" },
  US9229087690: { classification: "etf", source: "https://investor.vanguard.com/investment-products/etfs/profile/vti" },
};
export type VerifiedAsset = {
 assetId:string;symbol:string;name:string;classification:AssetClass;mint:string;coinGeckoId:string;
 underlyingSymbol:string;underlyingIsin:string;identitySource:string;classificationSource:string|null;decimals:number;tokenProgram:string;rwaId:string|null;
};
export const verifiedAssets: readonly VerifiedAsset[] = snapshot.map(asset => {
 const reviewed=classifications[asset.underlyingIsin];
 const rwa=rwaSnapshot.find(row=>row.assetId===asset.assetId && row.coinGeckoId===asset.coinGeckoId && row.mint===asset.mint && row.issuerId==="xstocks-ecosystem");
 const rwaType=rwa?.classification==="stock" || rwa?.classification==="etf" ? rwa.classification : null;
 const issuerType=asset.issuerClassification === "stock" || asset.issuerClassification === "etf" ? asset.issuerClassification : null;
 return {...asset,rwaId:rwaType?rwa!.rwaId:null,classification:rwaType??issuerType??reviewed?.classification??"unknown",classificationSource:rwaType?`https://pro-api.coingecko.com/api/v3/rwas/${encodeURIComponent(rwa!.rwaId)}?tokens=true`:issuerType?asset.identitySource:reviewed?.source??null};
});
