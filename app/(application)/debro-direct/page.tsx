import { Suspense } from "react";
import { connection } from "next/server";
import { getI18n } from "@/lib/i18n/index.mts";
import { readDevnetSnapshot } from "@/lib/debro-direct/read.mts";
import { lifecycleLabel, shortenAddress } from "@/lib/debro-direct/view.mts";
import DirectWalletPanel from "@/app/debro-direct/direct-wallet-panel";

export const metadata = { robots: { index: false, follow: false } };

export default function DirectPage() {
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="direct-shellMain">
    <section className="direct-hero">
      <p className="direct-eyebrow">{t("direct.eyebrow")}</p>
      <h1>{t("direct.title")}</h1>
      <p className="direct-intro">{t("direct.intro")}</p>
      <span className="direct-badge">{t("direct.environment")}</span>
    </section>

    {/* Live Devnet reads are request-time data behind a neutral streaming boundary. */}
    <Suspense fallback={<p className="direct-status">{t("direct.loading")}</p>}>
      <DirectSnapshotSection />
    </Suspense>

    <p className="direct-footer">{t("direct.notice")}</p>
  </main>;
}

async function DirectSnapshotSection() {
  const { t } = getI18n();
  await connection();
  let snapshot;
  try {
    snapshot = await readDevnetSnapshot();
  } catch {
    snapshot = null;
  }

  if (snapshot === null) {
    return <p className="direct-status" data-level="error" role="alert">{t("direct.error")}</p>;
  }

  return <>
    <div className="direct-grid">
      <section className="direct-card" aria-labelledby="direct-market-title">
        <h2 id="direct-market-title">{t("direct.section.market")}</h2>
        <p className="direct-meta">
          {t("direct.genesis")}: {shortenAddress(snapshot.genesisHash, 10, 8)}<br />
          {t("direct.checkedAt")}: {snapshot.checkedAt}
        </p>
        <dl className="direct-fields">
          <dt>{t("direct.field.program")}</dt><dd>{shortenAddress(snapshot.market.programAddress, 6, 6)}</dd>
          <dt>{t("direct.field.market")}</dt><dd>{shortenAddress(snapshot.market.marketAddress, 6, 6)}</dd>
          <dt>{t("direct.field.tokenProgram")}</dt><dd>{shortenAddress(snapshot.market.tokenProgram, 6, 6)}</dd>
          <dt>{t("direct.field.baseMint")}</dt><dd>{shortenAddress(snapshot.market.baseMint, 6, 6)}</dd>
          <dt>{t("direct.field.quoteMint")}</dt><dd>{shortenAddress(snapshot.market.quoteMint, 6, 6)}</dd>
          <dt>{t("direct.field.lotSize")}</dt><dd>{snapshot.market.baseLotSize}</dd>
          <dt>{t("direct.field.priceTick")}</dt><dd>{snapshot.market.priceTick}</dd>
          <dt>{t("direct.field.decimals")}</dt><dd>{snapshot.market.baseDecimals} / {snapshot.market.quoteDecimals}</dd>
          <dt>{t("direct.field.version")}</dt><dd>{snapshot.market.version}</dd>
          <dt>{t("direct.field.bump")}</dt><dd>{snapshot.market.bump}</dd>
        </dl>
      </section>

      <section className="direct-card" aria-labelledby="direct-orders-title">
        <h2 id="direct-orders-title">{t("direct.section.orders")}</h2>
        <p className="direct-meta">{t("direct.orders.count")}: {snapshot.orders.length}</p>
        {snapshot.orders.length === 0
          ? <div className="direct-empty">
            <strong>{t("direct.orders.emptyTitle")}</strong>
            <p>{t("direct.orders.emptyBody")}</p>
          </div>
          : <table className="direct-table">
            <thead>
              <tr>
                <th scope="col">{t("direct.table.side")}</th>
                <th scope="col">{t("direct.table.price")}</th>
                <th scope="col">{t("direct.table.lots")}</th>
                <th scope="col">{t("direct.table.base")}</th>
                <th scope="col">{t("direct.table.quote")}</th>
                <th scope="col">{t("direct.table.status")}</th>
                <th scope="col">{t("direct.table.maker")}</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.orders.map((order) => <tr key={order.address}>
                <td>{order.side}</td>
                <td>{order.priceDisplay}</td>
                <td>{order.remainingLots}</td>
                <td>{order.remainingBase}</td>
                <td>{order.remainingQuote}</td>
                <td>{lifecycleLabel(order.lifecycle)}</td>
                <td>{shortenAddress(order.maker)}</td>
              </tr>)}
            </tbody>
          </table>}
      </section>
    </div>
    <DirectWalletPanel />
  </>;
}
