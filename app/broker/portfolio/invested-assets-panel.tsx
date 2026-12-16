import { WalletFunds } from "../wallet-session";
import Button from "@/components/ui/Button";
import FinancialText from "@/components/ui/FinancialText";
import Skeleton from "@/components/ui/Skeleton";
import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";
import type { WalletPerformance } from "@/lib/portfolio/performance.mts";
import DataStatus from "../data-status";
import { PerformanceCoverage, PerformanceValue } from "../performance-value";
import type { InvestedView } from "../home/home-view.mts";

export default function InvestedAssetsPanel({ view, mainnet = false, onRefresh, performance = null,
  performanceStale = false, performanceUnavailable = false }: {
  view: InvestedView; mainnet?: boolean; onRefresh?: () => void;
  performance?: WalletPerformance | null; performanceStale?: boolean; performanceUnavailable?: boolean;
}) {
  const { t, currency, date } = getI18n();
  const total = view.kind === "value" || view.kind === "stale" ? view.total : undefined;
  const checkedAt =
    view.kind === "empty" || view.kind === "value" || view.kind === "partial" || view.kind === "stale"
      ? view.checkedAt
      : null;
  const lastKnown = view.kind === "value" || view.kind === "stale" ? view.lastKnown : undefined;
  const lastKnownTime = lastKnown?.at == null ? null : `${date(new Date(lastKnown.at), { dateStyle: "short", timeStyle: "short" })} UTC`;
  const lastKnownLabel = lastKnown ? [t("home.invested.lastKnown"), lastKnownTime].filter(Boolean).join(" · ") : null;
  const statusNote = [
    total === undefined ? null : t("broker.portfolio.estimated"),
    lastKnown ? [t("home.invested.lastKnown"), t("market.source"), lastKnownTime].filter(Boolean).join(" · ") : null,
  ].filter(Boolean).join(" · ");
  const issue = view.kind === "partial" ? t("home.invested.partial")
    : view.kind === "stale" ? t("home.invested.stale")
    : view.kind === "unavailable" ? t("home.invested.unavailableNote") : null;

  return (
    <Surface
      as="section"
      padding="md"
      className="portfolio-panel portfolio-invested"
      aria-labelledby="portfolio-invested-label"
      aria-busy={view.kind === "loading" ? true : undefined}
    >
      <h2 id="portfolio-invested-label" className="portfolio-panel__label">
        {t("home.invested.label")}
      </h2>

      {view.kind === "loading" ? (
        <Skeleton className="portfolio-invested__skeleton" width="min(220px, 70%)" height={40} radius="compact" label={t(mainnet ? "broker.portfolio.mainnetLoading" : "home.loading")} />
      ) : null}

      {view.kind === "empty" ? (
        <FinancialText variant="headline" className="portfolio-invested__value">
          {currency(0)}
        </FinancialText>
      ) : null}

      {total !== undefined ? (
        <FinancialText variant="headline" className="portfolio-invested__value">
          {currency(total)}
        </FinancialText>
      ) : null}

      {view.kind === "partial" || view.kind === "stale" && total === undefined || view.kind === "unavailable" ? (
        <p className="portfolio-invested__unavailable">
          <span aria-hidden="true">—</span>
          <span className="ds-visually-hidden">{t("home.invested.unavailable")}</span>
        </p>
      ) : null}

      {lastKnownLabel ? <p className="portfolio-panel__note">{lastKnownLabel}</p> : null}

      {performance ? (
        <div className="portfolio-performance-summary">
          <dl className="portfolio-performance-summary__values" aria-label={t("portfolio.performance.summary")}>
            <div>
              <dt>{t("portfolio.performance.realized")}</dt>
              <dd>
                <PerformanceValue value={performance.summary.realized.value} />
                <PerformanceCoverage metric={performance.summary.realized} kind="realized" />
              </dd>
            </div>
            <div>
              <dt>{t("portfolio.performance.unrealized")}</dt>
              <dd>
                <PerformanceValue value={performance.summary.unrealized.value} />
                <PerformanceCoverage metric={performance.summary.unrealized} kind="unrealized" />
              </dd>
            </div>
          </dl>
          <p className="portfolio-performance-summary__scope">
            {t("portfolio.performance.sourceShort")}
            {performance.holdingsStale ? ` · ${t("portfolio.performance.holdingsStale")}` : ""}
            {performanceStale ? ` · ${t("portfolio.performance.stale")}` : ""}
          </p>
        </div>
      ) : performanceUnavailable ? (
        <p className="portfolio-panel__note">{t("portfolio.performance.unavailable")}</p>
      ) : null}

      {issue ? (
        <div className="data-issue" role="status">
          <p>{issue}</p>
          {onRefresh ? <Button variant="ghost" size="sm" onClick={onRefresh}>{t("broker.catalog.refresh")}</Button> : null}
        </div>
      ) : null}
      <WalletFunds />
      <DataStatus checkedAt={checkedAt} note={statusNote || undefined}>
        {performance ? <>
          <p>
            {t("portfolio.performance.retrieved")}:{" "}
            <time dateTime={new Date(performance.retrievedAt).toISOString()}>
              {date(performance.retrievedAt, { dateStyle: "short", timeStyle: "short" })} UTC
            </time>
          </p>
          <p>{t("portfolio.performance.scope")}</p>
          <p>{t("portfolio.performance.methodology")}</p>
        </> : null}
      </DataStatus>
    </Surface>
  );
}
