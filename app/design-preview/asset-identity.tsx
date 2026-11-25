import AssetLogo from "./asset-logo";
import type { DemoAsset } from "./broker-data.mts";
export default function AssetIdentity({ asset }: { asset: DemoAsset }) {
  return <span className="broker-identity"><AssetLogo src={asset.logo} name={asset.name} /><span><strong>{asset.ticker}</strong><span className="broker-secondary broker-assetName">{asset.name}</span></span></span>;
}
