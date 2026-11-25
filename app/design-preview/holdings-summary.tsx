"use client";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import { exactQuantity } from "@/lib/portfolio/view.mts";
import { usePortfolio } from "./portfolio-query";
import { sortFinancialRows } from "./table-data.mts";
import AssetIdentity from "./asset-identity";
import HoldingsValue from "./holdings-value";
export default function HoldingsSummary({ limit = 5 }: { limit?: number }) {
  const { t, currency, date } = getI18n();
  const { query, state, rows, total } = usePortfolio();
  const positions = sortFinancialRows(rows, { key: "value", direction: "descending" });
  return <>
    {rows.length > 0 && <HoldingsValue total={total} />}
    <section className="broker-positions"><div className="broker-sectionHeading"><h2>{t("broker.positions")}</h2><Link href="/design-preview/portfolio">{t("broker.portfolio.link")} <span aria-hidden="true">↗</span></Link></div>
      <p className="broker-secondary" role="status" aria-busy={state === "loading"}>{t(`broker.portfolio.${state}`)}
        {query.data && <> · {t("broker.catalog.checked")}: {date(new Date(query.data.fetchedAt), { dateStyle: "short", timeStyle: "short" })}</>}
      </p>
      {positions.length > 0 ? <ul>{positions.slice(0, limit).map(position => <li key={position.asset.id}><Link className="broker-position" href={`/design-preview/assets/${position.asset.id}`}><AssetIdentity asset={position.asset} /><span className="broker-positionAmounts"><span className="broker-secondary">{t("broker.table.quantity")}: {exactQuantity(position.quantity)}</span><span className="broker-value">{position.value === null ? t("broker.unavailable") : currency(position.value)}</span></span></Link></li>)}</ul> : query.data ? <div className="broker-homeEmpty">
        <h3>{t(query.data.walletCount ? "broker.portfolio.emptyTitle" : "broker.portfolio.noWalletTitle")}</h3>
        <p className="broker-secondary">{t(query.data.walletCount ? "broker.portfolio.emptyDescription" : "broker.portfolio.noWalletDescription")}</p>
      </div> : null}
      {rows.length > 0 && <p className="broker-secondary broker-portfolioNote">{t("broker.portfolio.valuation")}</p>}
    </section>
  </>;
}
