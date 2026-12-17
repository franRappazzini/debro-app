import Link from "next/link";
import ShellIcon from "@/components/shell/icon";
import Skeleton from "@/components/ui/Skeleton";
import StateMessage from "@/components/ui/StateMessage";
import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";
import { exactQuantity } from "@/lib/portfolio/view.mts";
import AssetRow from "./asset-row";
import type { PositionsView } from "./home-view.mts";

export interface PositionsPanelProps {
  view: PositionsView;
  mainnet?: boolean;
  portfolioHref: string;
  discoverHref: string;
}

export default function PositionsPanel({ view, mainnet = false, portfolioHref, discoverHref }: PositionsPanelProps) {
  const { t } = getI18n();
  return (
    <Surface as="section" padding="none" className="home-panel home-positions" aria-labelledby="home-positions-title">
      <div className="home-panel__header">
        <h2 id="home-positions-title" className="home-panel__title">
          {t("broker.positions")}
        </h2>
        <Link className="home-panel__link" href={portfolioHref}>
          {t("broker.portfolio.link")}
        </Link>
      </div>

      <div className="home-panel__body">
        {view.kind === "select" && <StateMessage kind="empty" title={t("wallet.selectPrompt")} />}
        {view.kind === "loading" ? <PositionsSkeleton mainnet={mainnet} /> : null}
        {view.kind === "unavailable" ? (
          <StateMessage
            kind="unavailable"
            title={t("home.positions.unavailableTitle")}
            description={t(mainnet ? "broker.portfolio.mainnetUnavailable" : "home.positions.unavailableDescription")}
          />
        ) : null}
        {view.kind === "disabled" && <StateMessage kind="unavailable" title={t("broker.portfolio.readsDisabled")} />}
        {view.kind === "stale" && <StateMessage kind="stale" title={t("portfolio.stale")} />}
        {view.kind === "noWallet" ? (
          <StateMessage
            kind="empty"
            title={t("broker.portfolio.noWalletTitle")}
            description={t("broker.portfolio.noWalletDescription")}
          />
        ) : null}
        {view.kind === "empty" ? (
          <div className="home-empty">
            <ShellIcon name="portfolio" size={24} className="home-empty__icon" />
            <h3 className="home-empty__title">{t(mainnet ? "broker.portfolio.emptyTitle" : "home.positions.emptyTitle")}</h3>
            <p className="home-empty__text">{t(mainnet ? "broker.portfolio.mainnetEmpty" : "home.positions.emptyDescription")}</p>
            <Link className="ds-button ds-button--primary ds-button--md home-empty__action" href={discoverHref}>
              {t("broker.discover.link")}
            </Link>
          </div>
        ) : null}
        {(view.kind === "rows" || view.kind === "stale") && view.rows.length ? (
          <ul className="home-list">
            {view.rows.map((row) => (
              <li key={row.asset.id}>
                <AssetRow
                  href={`/assets/${row.asset.id}${row.network === "mainnet" ? "?network=mainnet" : ""}`}
                  asset={row.asset}
                  value={row.value}
                  quantity={exactQuantity(row.quantity)}
                  price={mainnet ? { value: row.asset.priceUsd ?? null, change: row.change ?? null } : undefined}
                  valuationStale={row.valuationLastKnown}
                  unavailableDescription={t("broker.unavailable")}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Surface>
  );
}

function PositionsSkeleton({ mainnet }: { mainnet: boolean }) {
  const { t } = getI18n();
  return (
    <div className="home-skeleton-list" role="status" aria-label={t(mainnet ? "broker.portfolio.mainnetLoading" : "home.loading")}>
      <span className="ds-visually-hidden">{t(mainnet ? "broker.portfolio.mainnetLoading" : "home.loading")}</span>
      {[0, 1, 2].map((index) => (
        <div className="home-skeleton-row" key={index} aria-hidden="true">
          <Skeleton width={32} height={32} radius="compact" />
          <Skeleton width="58%" height={14} />
        </div>
      ))}
    </div>
  );
}
