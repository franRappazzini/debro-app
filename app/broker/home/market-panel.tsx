import Link from "next/link";
import Button from "@/components/ui/Button";
import Skeleton from "@/components/ui/Skeleton";
import StateMessage from "@/components/ui/StateMessage";
import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";
import AssetRow from "./asset-row";
import { researchHref } from "../market-presentation.mts";
import type { MarketRow } from "./home-view.mts";

export type MarketStatus = "fresh" | "stale" | "error";

export interface MarketPanelProps {
  rows: readonly MarketRow[];
  status: MarketStatus;
  onRefresh: () => void;
  refreshing: boolean;
  discoverHref: string;
}

export default function MarketPanel({ rows, status, onRefresh, refreshing, discoverHref }: MarketPanelProps) {
  const { t } = getI18n();
  return (
    <Surface as="section" padding="none" className="home-panel home-market" aria-labelledby="home-market-title">
      <div className="home-panel__header">
        <div className="home-panel__heading">
          <h2 id="home-market-title" className="home-panel__title">
            {t("home.market.title")}
          </h2>
        </div>
      </div>

      <div className="home-panel__body">
        {status === "error" ? (
          <StateMessage
            kind="unavailable"
            title={t("home.market.unavailableTitle")}
            description={t("home.market.unavailableDescription")}
            action={
              <Button variant="secondary" size="sm" onClick={onRefresh} loading={refreshing}>
                {t("broker.catalog.refresh")}
              </Button>
            }
          />
        ) : (
          <>
            {status === "stale" ? (
              <div className="home-market__stale" role="status">
                <p className="home-panel__note">{t("home.market.stale")}</p>
                <Button variant="ghost" size="sm" onClick={onRefresh} loading={refreshing}>
                  {t("broker.catalog.refresh")}
                </Button>
              </div>
            ) : null}
            {rows.length === 0 ? <StateMessage kind="empty" title={t("home.market.empty")} /> : <ul className="home-list">
              {rows.map((row) => (
                <li key={row.asset.id}>
                  <AssetRow
                    href={researchHref(row.asset.id)}
                    asset={row.asset}
                    value={row.priceUsd}
                    valueText={row.priceText}
                    changeValue={row.changeValue}
                    scopeLabel={row.scopeLabel}
                    unavailableDescription={t("home.market.priceUnavailable")}
                  />
                </li>
              ))}
            </ul>}
          </>
        )}
      </div>

      <footer className="home-panel__footer">
        <Link className="home-panel__link home-panel__discover" href={discoverHref}>
          {t("home.market.discover")} <span aria-hidden="true">→</span>
        </Link>
        <details className="home-disclosure">
          <summary className="home-disclosure__summary">{t("home.market.priceDisclosure")}</summary>
          <p className="home-panel__note">{t(process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "market.contextCanary" : "market.context")} {t("market.note")}</p>
        </details>
        <a className="home-panel__note" href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer">{t("market.source")}</a>
      </footer>
    </Surface>
  );
}

export function MarketPanelLoading() {
  const { t } = getI18n();
  return (
    <Surface as="section" padding="none" className="home-panel home-market" aria-busy="true">
      <div className="home-panel__header">
        <div className="home-panel__heading">
          <h2 className="home-panel__title">{t("home.market.title")}</h2>
        </div>
      </div>
      <div className="home-panel__body">
        <div className="home-skeleton-list" role="status" aria-label={t("home.loading")}>
          <span className="ds-visually-hidden">{t("home.loading")}</span>
          {[0, 1, 2].map((index) => (
            <div className="home-skeleton-row" key={index} aria-hidden="true">
              <Skeleton width={32} height={32} radius="compact" />
              <Skeleton width="62%" height={14} />
            </div>
          ))}
        </div>
      </div>
    </Surface>
  );
}
