import { Suspense } from "react";
import { requireIdentity } from "@/lib/auth/server";
import PageSkeleton from "../../page-skeleton";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import AssetLogo from "../../asset-logo";
import { getI18n } from "@/lib/i18n/index.mts";
import { getCatalog } from "@/lib/xstocks/server";
import { endpoints } from "@/lib/xstocks/catalog.mts";
import { findCatalogAsset, catalogCharts } from "../../catalog-presentation.mts";
import { CatalogContent } from "../../catalog-status";
import { catalogSnapshot } from "@/lib/xstocks/view.mts";
import ReferencePrice from "../../reference-prices";
import BackButton from "../../back-button";
import ChartPanel from "../../chart-panel";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  await requireIdentity(`/design-preview/assets/${id}`);
  const catalog = await getCatalog();
  const asset = findCatalogAsset(id, catalog.assets);
  const { t } = getI18n();
  return { title: `${asset?.name ?? t("broker.asset.missing")} | ${t("brand.name")}` };
}
export default function AssetDetail(props: { params: Promise<{ id: string }> }) {
  return <Suspense fallback={<PageSkeleton kind="asset" />}><ProtectedAssetDetail {...props} /></Suspense>;
}
async function ProtectedAssetDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireIdentity(`/design-preview/assets/${id}`);
  const catalog = await getCatalog();
  const asset = findCatalogAsset(id, catalog.assets);
  if (!asset) {
    if (catalog.status === "fresh") notFound();
    return <main id="main-content" tabIndex={-1} className="broker-main broker-detail"><CatalogContent back={<BackButton />} snapshot={catalogSnapshot(catalog)}>{null}</CatalogContent></main>;
  }
  const details = catalogCharts(asset);
  const issuerUrl = `${endpoints[catalog.environment]}/public/assets/${encodeURIComponent(asset.ticker)}`;
  const { t, number } = getI18n();
  const unknown = t("broker.detail.unknown");
  return <main id="main-content" tabIndex={-1} className="broker-main broker-detail">
    <CatalogContent back={<BackButton />} snapshot={catalogSnapshot(catalog)}>
    <header className="broker-detailIdentity"><div className="broker-detailCompany"><AssetLogo src={asset.logo} name={asset.name} size={44} /><div><p>{asset.ticker}</p><h1>{asset.name}</h1></div></div><div className="broker-detailQuote"><p>{t("broker.catalog.referencePrice")}</p><ReferencePrice asset={{ id: asset.id, issuerId: asset.issuerId, ticker: asset.ticker, mint: asset.mint }} version={catalog.fetchedAt} /><span className="broker-secondary">{asset.change === null ? t("broker.detail.change") : number(asset.change, { style: "percent", signDisplay: "always", maximumFractionDigits: 2 })}</span><span className="broker-secondary">{t("broker.catalog.priceNote")}</span></div></header>
    <div className="broker-detailGrid">
      <ChartPanel details={details} />
      <aside className="broker-operations" aria-labelledby="instrument-information">
        <div className="broker-tradeActions"><button disabled title={t("broker.tradeDisabled")}>{t("broker.buy")}</button><button disabled title={t("broker.tradeDisabled")}>{t("broker.sell")}</button></div>
        <p className="broker-secondary broker-executionNote">{t("broker.detail.execution")}</p>
        <section><h2 id="instrument-information">{t("broker.detail.essential")}</h2><dl className="broker-instrumentData">
          <div><dt>{t("broker.detail.type")}</dt><dd>{asset.type ? t(`broker.type.${asset.type}`) : unknown}</dd></div>
          <div><dt>{t("broker.detail.underlying")}</dt><dd>{asset.underlying || unknown}</dd></div>
          <div><dt>{t("broker.detail.exchange")}</dt><dd>{asset.exchange ?? unknown}</dd></div>
          <div><dt>{t("broker.detail.network")}</dt><dd>{t("broker.catalog.network")}</dd></div>
          <div><dt>{t("broker.detail.workspace")}</dt><dd>{t(`broker.catalog.${catalog.environment}`)}</dd></div>
          <div><dt>{t("broker.catalog.verification")}</dt><dd>{t(`broker.catalog.${asset.verification}`)}</dd></div>
          <div><dt>{t("broker.catalog.issuerStatus")}</dt><dd>{t(asset.halted ? "broker.catalog.halted" : "broker.catalog.notHalted")}</dd></div>
        </dl></section>
        <details className="broker-technical"><summary>{t("broker.detail.technical")}</summary><dl className="broker-instrumentData">
          <div><dt>{t("broker.detail.tokenIsin")}</dt><dd>{asset.tokenIsin || unknown}</dd></div>
          <div><dt>{t("broker.detail.underlyingIsin")}</dt><dd>{asset.underlyingIsin || unknown}</dd></div>
          <div className="broker-mint"><dt>{t("broker.detail.mint")}</dt><dd>{asset.mint ?? unknown}</dd></div>
          <div><dt>{t("broker.catalog.decimals")}</dt><dd>{asset.decimals === null ? unknown : number(asset.decimals)}</dd></div>
          <div className="broker-mint"><dt>{t("broker.catalog.program")}</dt><dd>{asset.tokenProgram ?? unknown}</dd></div>
        </dl><p className="broker-secondary">{t("broker.catalog.mintNote")}</p></details>
        <div className="broker-metadataSource"><a href={issuerUrl} target="_blank" rel="noopener noreferrer">{t("broker.detail.source")} <span aria-hidden="true">↗</span></a></div>
      </aside>
    </div>
    </CatalogContent>
  </main>;
}
