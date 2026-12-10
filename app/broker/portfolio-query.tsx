"use client";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { selectedPortfolioOptions, refreshPortfolio } from "@/lib/data/portfolio.mts";
import { compatibleMarketAsset, compatibleMarketValuation, estimatedTotal, estimatedValue, portfolioState, positionMarketChange } from "@/lib/portfolio/view.mts";
import { positionAccounts } from "@/lib/portfolio/explorer.mts";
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
  // A Mainnet snapshot reads exactly the selected wallet; a Devnet snapshot
  // reads the verified associated set. Explorer links never cross that set.
  const readWallets = wallet ? [wallet] : query.data?.associatedWallets ?? [];
  const rows = positions.map(position => {
    const multiplierExpired = mainnet && position.multiplierChangeAt !== undefined && now >= position.multiplierChangeAt;
    // One exact-identity market observation feeds valuation, logos and the
    // 24h reference change; no position issues its own market request.
    const marketAsset = mainnet ? compatibleMarketAsset(position,
      market.data?.assets.find(asset => asset.assetId === position.asset.id)) : undefined;
    const compatible = !multiplierExpired && mainnet ? compatibleMarketValuation(position, marketAsset) : null;
    const price = mainnet ? multiplierExpired ? null : compatible?.price ?? position.indicativePriceUsd ?? null : prices.get(position.asset.id) ?? null;
    const network = query.data?.cluster ?? "devnet";
    return { asset: { ...position.asset, logo: marketAsset?.imageUrl ?? position.asset.logo ?? null, priceUsd: price, change: null },
      change: positionMarketChange(position, marketAsset, compatible), quantity: position.uiAmount, network,
      value: mainnet ? multiplierExpired ? null : compatible?.value ?? position.indicativeValueUsd ?? null : holdingsState === "stale" ? null : estimatedValue(position, price),
      tokenAccounts: positionAccounts(query.data?.tokenAccounts, readWallets, position.asset.mint) };
  });
  const state = mainnet && holdingsState === "holdings" && positions.some(position => position.multiplierChangeAt !== undefined && now >= position.multiplierChangeAt) ? "stale" : holdingsState;
  function refresh() { void refreshPortfolio(client, wallet).catch(() => undefined); }
  return { query, state, mainnet, rows, refresh, total: estimatedTotal(rows.map(row => row.value)), now } as const;
}
