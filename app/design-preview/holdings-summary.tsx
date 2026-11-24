import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import { valueHoldings, type Holding } from "./broker-data.mts";
import AssetIdentity from "./asset-identity";
export default function HoldingsSummary({ holdings, limit = 5 }: { holdings: readonly Holding[]; limit?: number }) {
  const { t, currency } = getI18n();
  const { total, positions } = valueHoldings(holdings);
  return <>
    <section className="broker-balance" aria-label={t("broker.total")}><p>{t("broker.total")}</p><strong>{total === null ? t("broker.unavailable") : currency(total)}</strong><span className="broker-secondary">{t("broker.usd")}</span></section>
    <section className="broker-positions"><div className="broker-sectionHeading"><h2>{t("broker.positions")}</h2><Link href="/design-preview/portfolio">{t("broker.portfolio.link")} <span aria-hidden="true">↗</span></Link></div>
      {positions.length ? <ul>{positions.slice(0, limit).map(position => <li key={position.assetId}>{position.asset ? <Link className="broker-position" href={`/design-preview/assets/${position.asset.id}`}><AssetIdentity asset={position.asset} /><span className="broker-value">{position.value === null ? t("broker.unavailable") : currency(position.value)}</span></Link> : <p>{t("broker.unavailable")}</p>}</li>)}</ul> : <p className="broker-noResults">{t("broker.empty")}</p>}
    </section>
  </>;
}
