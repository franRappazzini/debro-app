import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import { brokerAssets } from "../broker-data.mts";
import AssetIdentity from "../asset-identity";
export default function Discover() {
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="broker-main"><h1>{t("broker.nav.discover")}</h1><p className="broker-secondary">{t("broker.nextSlice")}</p><ul className="broker-assetList">{brokerAssets.map(asset => <li key={asset.id}><Link className="broker-position" href={`/design-preview/assets/${asset.id}`}><AssetIdentity asset={asset} /><span aria-hidden="true">→</span></Link></li>)}</ul></main>;
}
