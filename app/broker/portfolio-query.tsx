"use client";
import { useEffect, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { portfolioOptions } from "@/lib/data/portfolio.mts";
import { privateJson } from "@/lib/data/queries.mts";
import { estimatedTotal, estimatedValue, mainnetPositionValue, portfolioState, type MainnetPositionPrice } from "@/lib/portfolio/view.mts";
import { useReferencePrices } from "./reference-prices";

// Home and Portfolio observe the same session-owned query and presentation rules.
export function usePortfolio() {
  const query = useQuery(portfolioOptions);
  const client = useQueryClient();
  const [now, setNow] = useState(0);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 1_000);
    window.addEventListener("focus", update);
    return () => { clearInterval(timer); window.removeEventListener("focus", update); };
  }, []);
  const holdingsState = portfolioState(query.data, query.isError, now);
  const positions = query.data?.positions ?? [];
  const prices = useReferencePrices(query.data?.cluster === "mainnet" ? [] : positions.map(position => position.asset));
  const mainnetPositions = query.data?.cluster === "mainnet" ? positions : [];
  const mainnetPrices = useQueries({ queries: mainnetPositions.map(({ asset }) => ({
    queryKey: ["private", "mainnet-portfolio-price", asset.mint],
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<MainnetPositionPrice> =>
      privateJson(`/api/portfolio/prices?mint=${encodeURIComponent(asset.mint!)}`, signal),
    staleTime: 30_000, refetchInterval: 60_000, retry: false,
  })) });
  const market = mainnetPositions.map((position, index) => mainnetPositionValue(position, mainnetPrices[index].data, now));
  const rows = positions.map((position, index) => {
    const valuation = market[index];
    const price = mainnetPositions.length ? valuation?.priceUsd ?? null : prices.get(position.asset.id) ?? null;
    return { asset: { ...position.asset, priceUsd: price, change: null }, quantity: position.uiAmount, network: query.data?.cluster,
      value: mainnetPositions.length ? valuation?.value ?? null : holdingsState === "stale" ? null : estimatedValue(position, price) };
  });
  const state = holdingsState === "holdings" && market.some((value, index) => value && (value.stale || mainnetPrices[index].isError)) ? "stale" : holdingsState;
  const mainnet = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || query.data?.cluster === "mainnet";
  function refresh() {
    void query.refetch();
    if (mainnet) void client.invalidateQueries({ queryKey: ["private", "mainnet-portfolio-price"] });
  }
  return { query, state, mainnet, rows, refresh, total: estimatedTotal(rows.map(row => row.value)) } as const;
}
