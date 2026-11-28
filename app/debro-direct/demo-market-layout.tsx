"use client";

import type { ReactNode } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { pricePerLotAtomsToPerStock } from "@/lib/debro-direct/trading-units.mts";
import { sortBook } from "@/lib/debro-direct/broker-order.mts";
import type { DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";
import { DemoMarketIcon } from "@/app/design-preview/demo-market-identity";
import DemoPriceChart from "./demo-price-chart";

export default function DemoMarketLayout({ snapshot, book, ticket, onboarding }: {
  snapshot: DirectSnapshotDTO | null;
  book: ReactNode;
  ticket: ReactNode;
  onboarding?: ReactNode;
}) {
  const { t } = getI18n();
  const market = snapshot?.market;
  const { asks, bids } = sortBook(snapshot?.orders ?? [], market ?? null);
  const ask = market && asks[0] ? pricePerLotAtomsToPerStock(asks[0].price, market) : null;
  const bid = market && bids[0] ? pricePerLotAtomsToPerStock(bids[0].price, market) : null;

  return <>
    <header className="broker-detailIdentity direct-identity">
      <div className="broker-detailCompany">
        <DemoMarketIcon />
        <div><div className="direct-identityTitle"><h1>{t("demo.name")}</h1><span className="broker-liveLabel">{t("demo.live")}</span></div>
          <p>{t("direct.broker.subtitle")}</p>
        </div>
      </div>
      <dl className="direct-quotes">
        <div><dt>{t("demo.bestBid")}</dt><dd className="direct-buy">{bid ?? "—"}{bid !== null && <small> dUSDC</small>}</dd></div>
        <div><dt>{t("demo.bestAsk")}</dt><dd className="direct-sell">{ask ?? "—"}{ask !== null && <small> dUSDC</small>}</dd></div>
      </dl>
    </header>
    {onboarding}
    <div className="direct-tradingLayout">
      <DemoPriceChart />
      <aside className="direct-marketAside">{ticket}</aside>
      {book}
    </div>
  </>;
}
