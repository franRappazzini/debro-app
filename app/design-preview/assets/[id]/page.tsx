import { notFound } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import { brokerAssets } from "../../broker-data.mts";
import AssetIdentity from "../../asset-identity";
import BackButton from "../../back-button";
export function generateStaticParams() { return brokerAssets.map(asset => ({ id: asset.id })); }
export default async function AssetDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const asset = brokerAssets.find(asset => asset.id === id);
  if (!asset) notFound();
  const { t, currency } = getI18n();
  return <main id="main-content" tabIndex={-1} className="broker-main"><BackButton /><h1>{asset.name}</h1><AssetIdentity asset={asset} /><p className="broker-secondary">{t("broker.underlying")} {asset.underlying} · {asset.exchange}</p><section className="broker-balance"><p>{t("broker.price")}</p><strong>{asset.priceUsd === null ? t("broker.unavailable") : currency(asset.priceUsd)}</strong></section><p className="broker-secondary">{t("broker.nextSlice")}</p><div className="broker-tradeActions"><button disabled>{t("broker.buy")}</button><button disabled>{t("broker.sell")}</button></div><p className="broker-secondary">{t("broker.tradeDisabled")}</p></main>;
}
