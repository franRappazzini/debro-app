"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Pagination, StateMessage, Surface } from "@/components/ui";
import { investmentHistoryOptions } from "@/lib/data/investment-history.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import { exactQuantity } from "@/lib/portfolio/view.mts";
import type { InvestmentHistoryPage } from "@/lib/transactions/investment-history.mts";
import { useWalletSession } from "./wallet-session";

type Trade = InvestmentHistoryPage["trades"][number];

function amount(value: string | null, unit?: string) {
  const { t } = getI18n();
  return value === null ? <span className="history-muted">{t("broker.unavailable")}</span>
    : <>{exactQuantity(value)}{unit && ` ${unit}`}</>;
}

function TransactionLink({ signature, label }: { signature: string | null; label: string }) {
  const { t } = getI18n();
  return signature ? <a className="detail-link" href={`https://explorer.solana.com/tx/${encodeURIComponent(signature)}?cluster=mainnet`}
    target="_blank" rel="noopener noreferrer" aria-label={`${label} · ${signature} · ${t("history.opensExplorer")}`}>
    {label} ↗
  </a> : <span className="history-muted">{label} · {t("history.signatureUnavailable")}</span>;
}

function TradeRow({ trade }: { trade: Trade }) {
  const { t, date } = getI18n();
  const buy = trade.side === "buy";
  return <li className="history-row">
    <div className="history-row__heading">
      <h3>{t(buy ? "history.buy" : "history.sell")} <span className="history-asset">{trade.asset.symbol ?? trade.asset.mint}</span></h3>
      {trade.blockTimeMs === null ? <span>{t("history.timeUnavailable")}</span> :
        <time dateTime={new Date(trade.blockTimeMs).toISOString()}>{date(trade.blockTimeMs, { dateStyle: "medium", timeStyle: "short" })} UTC</time>}
    </div>
    <dl className="history-values">
      <div><dt>{t("broker.table.quantity")}</dt><dd>{amount(trade.quantity)}</dd></div>
      <div><dt>{t(buy ? "history.usdcPaid" : "history.usdcReceived")}</dt><dd>{amount(trade.investment.usdc, "USDC")}</dd></div>
      <div><dt>{t("history.nativeCosts")}</dt><dd>{amount(trade.investment.nativeCosts, "SOL")}</dd></div>
      {trade.investment.outputFee !== undefined && <div><dt>{t("history.outputFee")}</dt>
        <dd>{amount(trade.investment.outputFee, buy ? trade.asset.symbol ?? trade.asset.mint : "USDC")}</dd></div>}
    </dl>
    <TransactionLink signature={trade.investment.signature} label={t("history.investmentTransaction")} />
    {trade.funding === null && <p className="history-muted">{t("history.fundingUnavailable")}</p>}
    {trade.funding && <div className="history-funding">
      <dl className="history-values">
        <div><dt>{t("history.fundingPaid")}</dt><dd>{amount(trade.funding.usdc, "USDC")}</dd></div>
        <div><dt>{t("history.solReceived")}</dt><dd>{amount(trade.funding.solReceived, "SOL")}</dd></div>
        <div><dt>{t("history.nativeCosts")}</dt><dd>{amount(trade.funding.nativeCosts, "SOL")}</dd></div>
        {trade.funding.outputFee !== undefined && <div><dt>{t("history.outputFee")}</dt>
          <dd>{amount(trade.funding.outputFee, "SOL")}</dd></div>}
      </dl>
      <TransactionLink signature={trade.funding.signature} label={t("history.fundingTransaction")} />
    </div>}
  </li>;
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
      : <ul className="history-list" aria-label={t("detail.tradeHistory")}>{trades.map(trade => <TradeRow key={trade.id} trade={trade} />)}</ul>}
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

export default function InvestmentHistory({ assetId }: { assetId?: string }) {
  const { t } = getI18n();
  const session = useWalletSession();
  const titleId = useId();
  if (process.env.NEXT_PUBLIC_DEBRO_CANARY !== "true") return null;
  const wallet = session?.selected?.address;
  return <Surface as="section" padding="md" className="history-panel" aria-labelledby={titleId}>
    <h2 id={titleId}>{t(assetId ? "detail.tradeHistory" : "history.title")}</h2>
    <p className="history-muted">{t("history.scope")}</p>
    {wallet ? <HistoryPages key={JSON.stringify([session.sessionScope, wallet, assetId])} wallet={wallet} scope={session.sessionScope} assetId={assetId} />
      : session?.associationState === "unavailable" ? <StateMessage kind="unavailable" title={t("history.walletUnavailable")} />
      : session?.associationState === "verified" ? <StateMessage kind="unavailable" title={t(session.wallets.length ? "wallet.selectPrompt" : "wallet.noWallet")} />
      : <StateMessage kind="loading" title={t("history.loading")} />}
  </Surface>;
}
