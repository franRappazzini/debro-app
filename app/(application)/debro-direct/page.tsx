import { Suspense } from "react";
import { connection } from "next/server";
import { getI18n } from "@/lib/i18n/index.mts";
import { readDevnetSnapshot } from "@/lib/debro-direct/read.mts";
import { formatAtomsDisplay, shortenAddress } from "@/lib/debro-direct/view.mts";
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

  return <>
    {snapshot && <details className="direct-card direct-marketDetails">
        <summary>{t("direct.section.market")}</summary>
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
          <dt>{t("direct.field.lotSize")}</dt><dd>{formatAtomsDisplay(snapshot.market.baseLotSize, snapshot.market.baseDecimals)} dSTOCK</dd>
          <dt>{t("direct.field.priceTick")}</dt><dd>{formatAtomsDisplay(snapshot.market.priceTick, snapshot.market.quoteDecimals)} {t("direct.trade.perLot")}</dd>
          <dt>{t("direct.field.decimals")}</dt><dd>{snapshot.market.baseDecimals} / {snapshot.market.quoteDecimals}</dd>
          <dt>{t("direct.field.version")}</dt><dd>{snapshot.market.version}</dd>
          <dt>{t("direct.field.bump")}</dt><dd>{snapshot.market.bump}</dd>
        </dl>
      </details>}
    <DirectWalletPanel initial={snapshot} />
  </>;
}
