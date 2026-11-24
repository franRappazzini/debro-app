import { Suspense } from "react";
import { requireIdentity } from "@/lib/auth/server";
import AuthStatus from "@/app/auth/status";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Image from "next/image";
import { getI18n } from "@/lib/i18n/index.mts";
import { brokerAssets } from "../../broker-data.mts";
import { instrumentDetails } from "../../chart-data.mts";
import BackButton from "../../back-button";
import ChartPanel from "../../chart-panel";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  await requireIdentity(`/design-preview/assets/${id}`);
  const asset = brokerAssets.find(asset => asset.id === id);
  const { t } = getI18n();
  return { title: `${asset?.name ?? t("broker.asset.missing")} | ${t("brand.name")}` };
}
export function generateStaticParams() { return brokerAssets.map(asset => ({ id: asset.id })); }
export default function AssetDetail(props: { params: Promise<{ id: string }> }) {
  return <Suspense fallback={<AuthStatus />}><ProtectedAssetDetail {...props} /></Suspense>;
}
async function ProtectedAssetDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireIdentity(`/design-preview/assets/${id}`);
  const asset = brokerAssets.find(asset => asset.id === id);
  const details = instrumentDetails.find(details => details.id === id);
  if (!asset || !details) notFound();
  const { t, currency, date, number } = getI18n();
  const unknown = t("broker.detail.unknown");
  return <main id="main-content" tabIndex={-1} className="broker-main broker-detail">
    <BackButton />
    <header className="broker-detailIdentity"><div className="broker-detailCompany">{asset.logo && <Image src={asset.logo} alt="" width={44} height={44} unoptimized />}<div><p>{asset.ticker}</p><h1>{asset.name}</h1></div></div><div className="broker-detailQuote"><p>{t("broker.price")}</p><strong>{asset.priceUsd === null ? t("broker.unavailable") : currency(asset.priceUsd)}</strong><span className="broker-secondary">{asset.change === null ? t("broker.detail.change") : number(asset.change, { style: "percent", signDisplay: "always", maximumFractionDigits: 2 })}</span><span className="broker-secondary">{t("broker.detail.quoteNote")}</span></div></header>
    <div className="broker-detailGrid">
      <ChartPanel details={details} />
      <aside className="broker-operations" aria-labelledby="instrument-information">
        <div className="broker-tradeActions"><button disabled title={t("broker.tradeDisabled")}>{t("broker.buy")}</button><button disabled title={t("broker.tradeDisabled")}>{t("broker.sell")}</button></div>
        <p className="broker-secondary broker-executionNote">{t("broker.detail.execution")}</p>
        <section><h2 id="instrument-information">{t("broker.detail.essential")}</h2><dl className="broker-instrumentData">
          <div><dt>{t("broker.detail.type")}</dt><dd>{asset.type ? t(`broker.type.${asset.type}`) : unknown}</dd></div>
          <div><dt>{t("broker.detail.underlying")}</dt><dd>{asset.underlying}</dd></div>
          <div><dt>{t("broker.detail.exchange")}</dt><dd>{asset.exchange ?? unknown}</dd></div>
          <div><dt>{t("broker.detail.network")}</dt><dd>{t("broker.detail.networkValue")}</dd></div>
          <div><dt>{t("broker.detail.workspace")}</dt><dd>{t("broker.detail.workspaceValue")}</dd></div>
          <div><dt>{t("broker.detail.hours")}</dt><dd>{details.tradingHours ?? unknown}</dd></div>
        </dl></section>
        <details className="broker-technical"><summary>{t("broker.detail.technical")}</summary><dl className="broker-instrumentData">
          <div><dt>{t("broker.detail.tokenIsin")}</dt><dd>{details.tokenIsin ?? unknown}</dd></div>
          <div><dt>{t("broker.detail.underlyingIsin")}</dt><dd>{details.underlyingIsin ?? unknown}</dd></div>
          <div className="broker-mint"><dt>{t("broker.detail.mint")}</dt><dd>{details.solanaMintMainnet ?? unknown}</dd></div>
        </dl><p className="broker-secondary">{t("broker.detail.mintNote")}</p></details>
        <div className="broker-metadataSource"><a href={details.issuerUrl} target="_blank" rel="noopener noreferrer">{t("broker.detail.source")} <span aria-hidden="true">↗</span></a><p className="broker-secondary">{t("broker.detail.asOf")} · {date(new Date(`${details.reviewedOn}T00:00:00Z`))}</p></div>
      </aside>
    </div>
  </main>;
}
