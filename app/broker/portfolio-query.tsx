"use client";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { selectedPortfolioOptions, refreshPortfolio } from "@/lib/data/portfolio.mts";
import { compatibleMarketValuation, estimatedTotal, estimatedValue, portfolioState } from "@/lib/portfolio/view.mts";
import { useWalletSession } from "./wallet-session";
import { useReferencePrices } from "./reference-prices";
import { useMarketData } from "./market-query";

// Home and Portfolio observe the same session-owned query and presentation rules.
export function usePortfolio() {
  const session = useWalletSession();
  const wallet = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? session?.selected?.address : undefined;
  const query = useQuery({ ...selectedPortfolioOptions(wallet), enabled: false });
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
  const mainnet = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || query.data?.cluster === "mainnet";
  const market = useMarketData(mainnet && positions.length > 0);
  const rows = positions.map(position => {
    const multiplierExpired = mainnet && position.multiplierChangeAt !== undefined && now >= position.multiplierChangeAt;
    const compatible = !multiplierExpired && mainnet ? compatibleMarketValuation(position,
      market.data?.assets.find(asset => asset.assetId === position.asset.id)) : null;
    const price = mainnet ? multiplierExpired ? null : compatible?.price ?? position.indicativePriceUsd ?? null : prices.get(position.asset.id) ?? null;
    return { asset: { ...position.asset, priceUsd: price, change: null }, quantity: position.uiAmount, network: query.data?.cluster,
      value: mainnet ? multiplierExpired ? null : compatible?.value ?? position.indicativeValueUsd ?? null : holdingsState === "stale" ? null : estimatedValue(position, price) };
  });
  const state = mainnet && holdingsState === "holdings" && positions.some(position => position.multiplierChangeAt !== undefined && now >= position.multiplierChangeAt) ? "stale" : holdingsState;
  function refresh() { void refreshPortfolio(client, wallet).catch(() => undefined); }
  return { query, state, mainnet, rows, refresh, total: estimatedTotal(rows.map(row => row.value)) } as const;
}
