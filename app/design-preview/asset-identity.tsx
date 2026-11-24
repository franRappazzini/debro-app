import Image from "next/image";
import type { DemoAsset } from "./broker-data.mts";
export default function AssetIdentity({ asset }: { asset: DemoAsset }) {
  return <span className="broker-identity">{asset.logo ? <Image src={asset.logo} alt="" width={32} height={32} unoptimized /> : <span className="broker-logoFallback" aria-hidden="true">{asset.ticker.slice(0, 2)}</span>}<span><strong>{asset.ticker}</strong><span className="broker-secondary broker-assetName">{asset.name}</span></span></span>;
}
