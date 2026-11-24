import Image from "next/image";
import type { DemoAsset } from "./broker-data.mts";
export default function AssetIdentity({ asset }: { asset: DemoAsset }) {
  return <span className="broker-identity"><Image src={asset.logo} alt="" width={32} height={32} unoptimized /><span><strong>{asset.ticker}</strong><span className="broker-secondary broker-assetName">{asset.name}</span></span></span>;
}
