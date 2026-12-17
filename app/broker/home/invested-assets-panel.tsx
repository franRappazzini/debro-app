import { WalletFunds } from "../wallet-session";
import Button from "@/components/ui/Button";
import FinancialText from "@/components/ui/FinancialText";
import Skeleton from "@/components/ui/Skeleton";
import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";
import AllocationBar from "./allocation-bar";
import DataStatus from "../data-status";
import type { InvestedView } from "./home-view.mts";

export default function InvestedAssetsPanel({ view, mainnet = false, onRefresh }: { view: InvestedView; mainnet?: boolean; onRefresh?: () => void }) {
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
  // One visible freshness line per condition instead of several overlapping notes.
  const issue = view.kind === "partial" ? t("home.invested.partial")
    : view.kind === "stale" ? t("home.invested.stale")
    : view.kind === "unavailable" ? t("home.invested.unavailableNote") : null;

  return (
    <Surface
      as="section"
      padding="md"
      className="home-panel home-invested"
      aria-labelledby="home-invested-label"
      aria-busy={view.kind === "loading" ? true : undefined}
    >
      <h2 id="home-invested-label" className="home-panel__label">
        {t("home.invested.label")}
      </h2>

      {view.kind === "select" && <p role="status">{t("wallet.selectPrompt")}</p>}
      {view.kind === "loading" ? (
        <Skeleton className="home-invested__skeleton" width="min(220px, 70%)" height={40} radius="compact" label={t(mainnet ? "broker.portfolio.mainnetLoading" : "home.loading")} />
      ) : null}

      {view.kind === "empty" ? (
        <FinancialText variant="headline" className="home-invested__value">
          {currency(0)}
        </FinancialText>
      ) : null}

      {total !== undefined ? (
        <FinancialText variant="headline" className="home-invested__value">
          {currency(total)}
        </FinancialText>
      ) : null}

      {view.kind === "partial" || view.kind === "stale" && total === undefined || view.kind === "unavailable" ? (
        <p className="home-invested__unavailable">
          <span aria-hidden="true">—</span>
          <span className="ds-visually-hidden">{t("home.invested.unavailable")}</span>
        </p>
      ) : null}

      {view.kind === "value" && view.allocation ? <AllocationBar segments={view.allocation} /> : null}

      {lastKnownLabel ? <p className="home-panel__note">{lastKnownLabel}</p> : null}

      {issue ? (
        <div className="data-issue" role="status">
          <p>{issue}</p>
          {onRefresh ? <Button variant="ghost" size="sm" onClick={onRefresh}>{t("broker.catalog.refresh")}</Button> : null}
        </div>
      ) : null}
      <WalletFunds />
      <DataStatus checkedAt={checkedAt} note={statusNote || undefined} />
    </Surface>
  );
}
