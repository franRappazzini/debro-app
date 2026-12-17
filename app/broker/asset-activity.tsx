"use client";
import { Button, FinancialTable, Skeleton, StateMessage, Surface } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { exactQuantity } from "@/lib/portfolio/view.mts";
import { usePortfolio } from "./portfolio-query";
import InvestmentHistory from "./investment-history";
import AssetIdentity from "./asset-identity";
import TokenAccountLinks from "./token-account-links";
import ActivityTabs from "./activity-tabs";

export default function AssetActivity({ assetId, mint, developmentHistory = false }: { assetId: string; mint: string | null; developmentHistory?: boolean }) {
  const { t, currency } = getI18n();
  const { query, state, mainnet, rows, retry: retryHoldings } = usePortfolio();
  const positions = mint === null ? [] : rows.filter(row => row.asset.id === assetId && row.asset.mint === mint);
  const retry = <Button variant="secondary" size="sm" loading={query.isFetching} onClick={() => { void retryHoldings(); }}>{t("broker.retry")}</Button>;
  const content = () => {
    if (state === "loading") return <Skeleton height="56px" label={t(mainnet ? "broker.portfolio.mainnetLoading" : "broker.portfolio.loading")} />;
    if (state === "select") return <StateMessage kind="empty" title={t("wallet.selectPrompt")} />;
    if (state === "disabled") return <StateMessage kind="unavailable" title={t("broker.portfolio.readsDisabled")} />;
    if (state === "unavailable") return <StateMessage kind="unavailable" title={t("detail.holdingsUnavailable")} description={mainnet ? t("broker.portfolio.mainnetUnavailable") : undefined} action={retry} />;
    if (state === "noWallet" || (query.data && !query.data.walletCount)) return <>{state === "stale" && <StateMessage kind="stale" title={t("detail.staleHoldings")} action={retry} />}<StateMessage kind="unavailable" title={t("detail.walletUnavailable")} /></>;
    if (mint === null) return <StateMessage kind="unavailable" title={t("detail.holdingsUnavailable")} />;
    return <>{state === "stale" && <StateMessage kind="stale" title={t("detail.staleHoldings")} action={retry} />}<p className="detail-muted">{t("detail.holdingsScope")}</p>{positions.length ? <><FinancialTable className="detail-holdings-table" label={t("detail.positions")} rows={positions} rowKey={row => row.asset.id} columns={[
      { key: "asset", header: t("broker.table.asset"), rowHeader: true, render: row => <AssetIdentity asset={row.asset} /> },
      { key: "quantity", header: t("broker.table.quantity"), align: "right", render: row => exactQuantity(row.quantity) },
      { key: "value", header: t("detail.value"), align: "right", render: row => row.value === null ? <span className="detail-muted" aria-label={t("broker.unavailable")}>—</span> : <>{currency(row.value)}{row.valuationLastKnown ? <span className="ds-visually-hidden"> {t("home.invested.lastKnown")}</span> : null}</> },
      { key: "explorer", header: t("portfolio.explorer"), align: "right", render: row => <TokenAccountLinks accounts={row.tokenAccounts} cluster={row.network} /> },
    ]}/><div className="detail-holdings-mobile">{positions.map(row => <div key={row.asset.id}><AssetIdentity asset={row.asset} /><span className="detail-holdings-mobile__amount"><span>{exactQuantity(row.quantity)}</span><span>{row.value === null ? <span aria-label={t("broker.unavailable")}>—</span> : <>{currency(row.value)}{row.valuationLastKnown ? <span className="ds-visually-hidden"> {t("home.invested.lastKnown")}</span> : null}</>}</span></span><TokenAccountLinks accounts={row.tokenAccounts} cluster={row.network} /></div>)}</div></> : state !== "stale" && <StateMessage kind="empty" title={t(mainnet ? "detail.noMainnetPosition" : "detail.noPosition")} />}</>;
  };
  return <div className="detail-activity">
    <Surface padding="md"><ActivityTabs label={t("detail.activity")} primaryLabel={t("detail.positions")} primary={content()} developmentHistory={developmentHistory} history={mint ? <InvestmentHistory assetId={assetId} developmentHistory={developmentHistory} /> : undefined} /></Surface>
  </div>;
}
