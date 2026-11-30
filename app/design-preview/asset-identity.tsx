import AssetLogo from "./asset-logo";
export type AssetIdentityValue = { ticker: string; name: string; logo: string | null };
export default function AssetIdentity({ asset }: { asset: AssetIdentityValue }) {
  return <span className="broker-identity"><AssetLogo src={asset.logo} name={asset.name} /><span><strong>{asset.ticker}</strong><span className="broker-secondary broker-assetName" title={asset.name}>{asset.name}</span></span></span>;
}
