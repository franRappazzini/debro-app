"use client";
import Link from "next/link";
import { useState } from "react";
import { Button, FinancialTable, Skeleton, StateMessage, Surface, Tabs } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { exactQuantity } from "@/lib/portfolio/view.mts";
import { usePortfolio } from "./portfolio-query";
import AssetIdentity from "./asset-identity";

type Activity = "balances" | "positions" | "orders" | "orderHistory" | "tradeHistory";
export default function AssetActivity({ assetId, mint }: { assetId: string; mint: string | null }) {
  const { t, currency } = getI18n();
  const { query, state, mainnet, rows } = usePortfolio();
  const [tab, setTab] = useState<Activity>("balances");
  const holdings = (selected: boolean) => {
    const visible = selected ? rows.filter(row => mint !== null && row.asset.id === assetId && row.asset.mint === mint) : rows;
    if (state === "loading") return <Skeleton height="56px" label={t(mainnet ? "broker.portfolio.mainnetLoading" : "broker.portfolio.loading")} />;
    if (state === "disabled") return <StateMessage kind="unavailable" title={t("broker.portfolio.readsDisabled")} />;
    if (state === "unavailable") return <StateMessage kind="unavailable" title={t("detail.holdingsUnavailable")} description={mainnet ? t("broker.portfolio.mainnetUnavailable") : undefined} action={<Button variant="secondary" size="sm" loading={query.isFetching} onClick={() => { void query.refetch(); }}>{t("broker.retry")}</Button>} />;
    if (state === "noWallet" || (query.data && !query.data.walletCount)) return <>{state === "stale" && <StateMessage kind="stale" title={t("detail.staleHoldings")} action={<Button variant="secondary" size="sm" loading={query.isFetching} onClick={() => { void query.refetch(); }}>{t("broker.retry")}</Button>} />}<StateMessage kind="unavailable" title={t("detail.walletUnavailable")} /></>;
    if (selected && !mint) return <StateMessage kind="unavailable" title={t("detail.holdingsUnavailable")} />;
    return <>{state === "stale" && <StateMessage kind="stale" title={t("detail.staleHoldings")} action={<Button variant="secondary" size="sm" loading={query.isFetching} onClick={() => { void query.refetch(); }}>{t("broker.retry")}</Button>} />}{selected && <p className="detail-muted">{t("detail.holdingsScope")}</p>}{visible.length ? <><FinancialTable className="detail-holdings-table" label={t(selected ? "detail.positions" : "detail.balances")} rows={visible} rowKey={row => row.asset.id} columns={[
      { key: "asset", header: t("broker.table.asset"), rowHeader: true, render: row => <AssetIdentity asset={row.asset} /> },
      { key: "quantity", header: t(selected ? "broker.table.quantity" : "detail.balance"), align: "right", render: row => exactQuantity(row.quantity) },
      { key: "value", header: t("detail.value"), align: "right", render: row => row.value === null ? <span className="detail-muted" aria-label={t("broker.unavailable")}>—</span> : currency(row.value) },
    ]}/><div className="detail-holdings-mobile">{visible.map(row => <div key={row.asset.id}><AssetIdentity asset={row.asset} /><span><span>{exactQuantity(row.quantity)}</span><span>{row.value === null ? <span aria-label={t("broker.unavailable")}>—</span> : currency(row.value)}</span></span></div>)}</div></> : state !== "stale" && <StateMessage kind="empty" title={t(mainnet ? selected ? "detail.noMainnetPosition" : "broker.portfolio.mainnetEmpty" : selected ? "detail.noPosition" : "detail.noBalances")} />}{!selected && <Link className="detail-link" href="/portfolio">{t("detail.viewPortfolio")}</Link>}</>;
  };
  return <Surface padding="md" className="detail-activity"><Tabs label={t("detail.activity")} value={tab} onChange={setTab} options={[
    { value: "balances", label: t("detail.balances"), content: holdings(false) },
    { value: "positions", label: t("detail.positions"), content: holdings(true) },
    { value: "orders", label: t("detail.orders"), content: <StateMessage kind="unavailable" title={t("detail.ordersUnavailable")} /> },
    { value: "orderHistory", label: t("detail.orderHistory"), content: <StateMessage kind="unavailable" title={t("detail.orderHistoryUnavailable")} /> },
    { value: "tradeHistory", label: t("detail.tradeHistory"), content: <StateMessage kind="unavailable" title={t("detail.tradeHistoryUnavailable")} /> },
  ]} /></Surface>;
}
