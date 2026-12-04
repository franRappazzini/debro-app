import { WalletFunds } from "../wallet-session";
import FinancialText from "@/components/ui/FinancialText";
import Skeleton from "@/components/ui/Skeleton";
import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";
import type { InvestedView } from "../home/home-view.mts";

export default function InvestedAssetsPanel({ view, mainnet = false }: { view: InvestedView; mainnet?: boolean }) {
  const { t, currency, date } = getI18n();
  const total = view.kind === "value" || view.kind === "stale" ? view.total : undefined;
  const checkedAt =
    view.kind === "empty" || view.kind === "value" || view.kind === "partial" || view.kind === "stale"
      ? view.checkedAt
      : null;
  const checked =
    checkedAt === null
      ? null
      : `${t("home.invested.updated")}: ${date(new Date(checkedAt), { dateStyle: "short", timeStyle: "short" })}`;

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
        <p className="portfolio-invested__unavailable" role="status">
          <span aria-hidden="true">—</span>
          <span className="ds-visually-hidden">{t("home.invested.unavailable")}</span>
        </p>
      ) : null}

      {total !== undefined ? <p className="portfolio-panel__note">{t("broker.portfolio.estimated")}</p> : null}
      {view.kind === "partial" ? <p className="portfolio-panel__note">{t("home.invested.partial")}</p> : null}
      {view.kind === "stale" ? (
        <p className="portfolio-panel__note portfolio-panel__note--stale" role="status">
          {t("home.invested.stale")}
        </p>
      ) : null}
      <WalletFunds />
      {checked ? <p className="portfolio-panel__note portfolio-panel__checked">{checked}</p> : null}
    </Surface>
  );
}
