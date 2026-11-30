"use client";

import type { Catalog } from "@/lib/xstocks/catalog.mts";
import { catalogSnapshot } from "@/lib/xstocks/view.mts";
import { useCatalog, unavailableCatalog } from "./catalog-query";
import { useSnapshotStatus } from "./catalog-status";
import { usePortfolio } from "./portfolio-query";
import { useReferencePrices } from "./reference-prices";
import HomeLayout from "./home/home-layout";
import InvestedAssetsPanel from "./home/invested-assets-panel";
import PositionsPanel from "./home/positions-panel";
import MarketPanel, { MarketPanelLoading } from "./home/market-panel";
import { investedView, positionsView, selectMarketAssets } from "./home/home-view.mts";

const portfolioHref = "/design-preview/portfolio";
const discoverHref = "/design-preview/discover";

/**
 * Binds the existing session-owned portfolio, catalog and reference-price
 * queries to the presentational Home composition.
 */
export default function HomeOverview() {
  const portfolio = usePortfolio();
  const catalogQuery = useCatalog();
  const checkedAt = portfolio.query.data?.fetchedAt ?? null;
  const invested = investedView(portfolio.state, portfolio.total, portfolio.rows, checkedAt);
  const positions = positionsView(portfolio.state, portfolio.rows);

  return (
    <HomeLayout
      invested={<InvestedAssetsPanel view={invested} />}
      positions={
        <PositionsPanel view={positions} portfolioHref={portfolioHref} discoverHref={discoverHref} />
      }
      market={
        !catalogQuery.data && catalogQuery.isPending ? (
          <MarketPanelLoading />
        ) : (
          <MarketPanelConnection
            catalog={catalogQuery.data ?? unavailableCatalog}
            onRefresh={() => {
              void catalogQuery.refetch();
            }}
            refreshing={catalogQuery.isFetching}
            discoverHref={discoverHref}
          />
        )
      }
    />
  );
}

function MarketPanelConnection({
  catalog,
  onRefresh,
  refreshing,
  discoverHref,
}: {
  catalog: Catalog;
  onRefresh: () => void;
  refreshing: boolean;
  discoverHref: string;
}) {
  const status = useSnapshotStatus(catalogSnapshot(catalog));
  const assets = selectMarketAssets(catalog.assets, 4);
  const prices = useReferencePrices(assets);
  const rows = assets.map((asset) => ({ asset, priceUsd: prices.get(asset.id) ?? null }));

  return (
    <MarketPanel
      rows={rows}
      status={status}
      onRefresh={onRefresh}
      refreshing={refreshing}
      discoverHref={discoverHref}
    />
  );
}
