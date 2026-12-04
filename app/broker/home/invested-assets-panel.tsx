import { WalletFunds } from "../wallet-session";
import FinancialText from "@/components/ui/FinancialText";
import Skeleton from "@/components/ui/Skeleton";
import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";
import AllocationBar from "./allocation-bar";
import type { InvestedView } from "./home-view.mts";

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
      className="home-panel home-invested"
      aria-labelledby="home-invested-label"
      aria-busy={view.kind === "loading" ? true : undefined}
    >
      <h2 id="home-invested-label" className="home-panel__label">
        {t("home.invested.label")}
      </h2>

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
        <p className="home-invested__unavailable" role="status">
          {t("home.invested.unavailable")}
        </p>
      ) : null}

      {view.kind === "value" && view.allocation ? <AllocationBar segments={view.allocation} /> : null}

      {total !== undefined ? <p className="home-panel__note">{t("broker.portfolio.estimated")}</p> : null}
      {view.kind === "partial" ? <p className="home-panel__note">{t("home.invested.partial")}</p> : null}
      {view.kind === "unavailable" ? <p className="home-panel__note">{t("home.invested.unavailableNote")}</p> : null}
      {view.kind === "stale" ? (
        <p className="home-panel__note home-panel__note--stale" role="status">
          {t("home.invested.stale")}
        </p>
      ) : null}
      <WalletFunds />
      {checked ? <p className="home-panel__note home-panel__checked">{checked}</p> : null}
    </Surface>
  );
}
