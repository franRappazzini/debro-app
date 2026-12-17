"use client";

import { Fragment, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Pagination, StateMessage } from "@/components/ui";
import { investmentHistoryOptions } from "@/lib/data/investment-history.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import { exactQuantity } from "@/lib/portfolio/view.mts";
import type { InvestmentHistoryPage } from "@/lib/transactions/investment-history.mts";
import { useWalletSession } from "./wallet-session";
import TransactionSignatureLink from "./transaction-signature-link";

type Trade = InvestmentHistoryPage["trades"][number];

function amount(value: string | null, unit?: string) {
  const { t } = getI18n();
  return value === null ? <span className="history-muted">{t("broker.unavailable")}</span>
    : <>{exactQuantity(value)}{unit && ` ${unit}`}</>;
}

function TransactionLink({ signature, label }: { signature: string | null; label: string }) {
  const { t } = getI18n();
  return <div className="history-transaction">
    <span className="history-muted">{label}</span>
    <TransactionSignatureLink signature={signature} cluster="mainnet" label={label}
      fallback={<span className="history-muted">{t("history.signatureUnavailable")}</span>} />
  </div>;
}

function TradeRow({ trade }: { trade: Trade }) {
  const { t, date } = getI18n();
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const buy = trade.side === "buy";
  const time = trade.blockTimeMs === null ? t("history.timeUnavailable") :
    <time dateTime={new Date(trade.blockTimeMs).toISOString()}>{date(trade.blockTimeMs, { dateStyle: "medium", timeStyle: "short" })} UTC</time>;
  return <Fragment>
    <tr className="history-summary">
      <th scope="row" data-label={t("broker.table.asset")}><span className="history-asset">{trade.asset.symbol ?? trade.asset.mint}</span></th>
      <td data-label={t("history.side")}>{t(buy ? "history.buy" : "history.sell")}</td>
      <td data-label={t("broker.table.quantity")}>{amount(trade.quantity)}</td>
      <td data-label={t("history.amount")}>{amount(trade.investment.usdc, "USDC")}</td>
      <td data-label={t("history.date")}>{time}</td>
      <td className="history-actions">
        <TransactionSignatureLink signature={trade.investment.signature} cluster="mainnet" label={t("history.investmentTransaction")} />
        <button type="button" aria-expanded={expanded} aria-controls={detailId} aria-label={`${t("history.details")} · ${trade.asset.symbol ?? trade.asset.mint} · ${t(buy ? "history.buy" : "history.sell")}`} onClick={() => setExpanded(!expanded)}>{expanded ? "⌃" : "⌄"}</button>
      </td>
    </tr>
    <tr className="history-detail-row" hidden={!expanded}><td colSpan={6}><div id={detailId} role="region" aria-label={t("history.details")}>
      <dl className="history-values">
        <div><dt>{t("broker.table.quantity")}</dt><dd>{amount(trade.quantity)}</dd></div>
        <div><dt>{t(buy ? "history.usdcPaid" : "history.usdcReceived")}</dt><dd>{amount(trade.investment.usdc, "USDC")}</dd></div>
        <div><dt>{t("history.nativeCosts")}</dt><dd>{amount(trade.investment.nativeCosts, "SOL")}</dd></div>
        {trade.investment.outputFee !== undefined && <div><dt>{t("history.outputFee")}</dt><dd>{amount(trade.investment.outputFee, buy ? trade.asset.symbol ?? trade.asset.mint : "USDC")}</dd></div>}
        <div><dt>{t("history.date")}</dt><dd>{time}</dd></div>
      </dl>
      <TransactionLink signature={trade.investment.signature} label={t("history.investmentTransaction")} />
      {trade.funding === null && <p className="history-muted">{t("history.fundingUnavailable")}</p>}
      {trade.funding && <div className="history-funding"><dl className="history-values">
        <div><dt>{t("history.fundingPaid")}</dt><dd>{amount(trade.funding.usdc, "USDC")}</dd></div>
        <div><dt>{t("history.solReceived")}</dt><dd>{amount(trade.funding.solReceived, "SOL")}</dd></div>
        <div><dt>{t("history.nativeCosts")}</dt><dd>{amount(trade.funding.nativeCosts, "SOL")}</dd></div>
        {trade.funding.outputFee !== undefined && <div><dt>{t("history.outputFee")}</dt><dd>{amount(trade.funding.outputFee, "SOL")}</dd></div>}
      </dl><TransactionLink signature={trade.funding.signature} label={t("history.fundingTransaction")} /></div>}
    </div></td></tr>
  </Fragment>;
}

function HistoryPages({ wallet, scope, assetId }: { wallet: string; scope: string; assetId?: string }) {
  const { t, plural } = getI18n();
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const query = useQuery(investmentHistoryOptions(wallet, scope, assetId, pages[pages.length - 1]));
  const trades = query.isError ? [] : query.data?.trades ?? [];
  const next = query.isError ? null : query.data?.nextCursor;
  const hasPrevious = pages.length > 1;
  return <>
    {query.isPending ? <StateMessage kind="loading" title={t("history.loading")} />
      : query.isError ? <StateMessage kind="error" title={t("history.unavailable")} action={
        <Button variant="secondary" size="sm" loading={query.isFetching} onClick={() => void query.refetch()}>{t("broker.retry")}</Button>
      } />
      : trades.length === 0 ? <StateMessage kind="empty" title={t("history.empty")} />
      : <table className="ds-financial-table history-table"><caption className="ds-visually-hidden">{t("detail.tradeHistory")}</caption><thead><tr>
        <th scope="col">{t("broker.table.asset")}</th><th scope="col">{t("history.side")}</th><th scope="col">{t("broker.table.quantity")}</th><th scope="col">{t("history.amount")}</th><th scope="col">{t("history.date")}</th><th scope="col"><span className="ds-visually-hidden">{t("history.details")}</span></th>
      </tr></thead><tbody>{trades.map(trade => <TradeRow key={`${pages[pages.length - 1] ?? "first"}:${trade.id}`} trade={trade} />)}</tbody></table>}
    {(hasPrevious || next) && <Pagination
      summary={trades.length > 0 ? plural("history.trades", trades.length) : null}
      status={plural("history.page", pages.length)}
      previousLabel={t("history.newer")} nextLabel={t("history.older")}
      canPrevious={hasPrevious} canNext={Boolean(next) && !query.isFetching}
      onPrevious={() => setPages(pages.slice(0, -1))}
      onNext={() => { if (next) setPages([...pages, next]); }}
    />}
  </>;
}

export default function InvestmentHistory({ assetId, developmentHistory = false }: { assetId?: string; developmentHistory?: boolean }) {
  const { t } = getI18n();
  const session = useWalletSession();
  if (process.env.NEXT_PUBLIC_DEBRO_CANARY !== "true" && !developmentHistory) return null;
  const wallet = session?.selected?.address;
  return <div className="history-panel">
    <p className="history-muted">{t("history.scope")}</p>
    {wallet ? <HistoryPages key={JSON.stringify([session.sessionScope, wallet, assetId])} wallet={wallet} scope={session.sessionScope} assetId={assetId} />
      : session?.associationState === "unavailable" ? <StateMessage kind="unavailable" title={t("history.walletUnavailable")} />
      : session?.associationState === "verified" ? <StateMessage kind="unavailable" title={t(session.wallets.length ? "wallet.selectPrompt" : "wallet.noWallet")} />
      : <StateMessage kind="loading" title={t("history.loading")} />}
  </div>;
}
