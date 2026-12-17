"use client";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { associationOptions, selectedPortfolioOptions, refreshPortfolio } from "@/lib/data/portfolio.mts";
import { refreshMarketData } from "@/lib/data/queries.mts";
import { marketRetentionMs, marketValuationRetentionMs, type MarketDataResult } from "@/lib/market-data/contract.mts";
import { compatibleMarketAsset, compatibleMarketValuation, estimatedTotal, estimatedValue, lastKnownValuation, portfolioState, positionMarketChange } from "@/lib/portfolio/view.mts";
import { jupiterPositionValue, totalJupiterPositionValues } from "@/lib/portfolio/jupiter-portfolio-display.mts";
import { positionAccounts } from "@/lib/portfolio/explorer.mts";
import { useWalletSession } from "./wallet-session";
import { useReferencePrices } from "./reference-prices";
import { useMarketData } from "./market-query";
import { marketAtElapsed } from "./market-freshness.mts";
import { useDevelopmentMainnetReads } from "@/app/auth/chain";

// Home and Portfolio observe the same session-owned query and presentation rules.
export function usePortfolio() {
  const session = useWalletSession();
  const mainnetReads = useDevelopmentMainnetReads();
  const wallet = mainnetReads || process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? session?.selected?.address : undefined;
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
  const holdingsState = mainnetReads && !wallet
    ? session?.state === "select" || session?.state === "noWallet" || session?.state === "unavailable" ? session.state : "loading"
    : portfolioState(query.data, query.isError, now);
  const positions = query.data?.positions ?? [];
  const prices = useReferencePrices(query.data?.cluster === "mainnet" ? [] : positions.map(position => position.asset));
  const mainnet = mainnetReads || process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || query.data?.cluster === "mainnet";
  const jupiterValuations = query.data?.jupiterValuations;
  const candidateValues = jupiterValuations === undefined ? undefined : positions.map(position =>
    jupiterPositionValue(jupiterValuations, position, holdingsState === "holdings" ? now : 0));
  const market = useMarketData(mainnet && positions.length > 0 && candidateValues === undefined);
  // The market panels expire an observation after 15 minutes. Valuation display
  // keeps the same compatible observation longer, honestly marked last known,
  // while every identity/unit/multiplier check below still applies.
  const retainedMarket = mainnet && market.raw ? marketAtElapsed(market.raw, market.elapsed, marketValuationRetentionMs) : undefined;
  const observation = (data: MarketDataResult | undefined, assetId: string) => data?.assets.find(asset => asset.assetId === assetId);
  // Server-relative age: no assumption that the browser and server clocks match.
  const observationAge = (at: number | null) => at === null ? null
    : Math.max(0, ((market.raw?.retrievedAt ?? at) - at) + market.elapsed);
  // A Mainnet snapshot reads exactly the selected wallet; a Devnet snapshot
  // reads the verified associated set. Explorer links never cross that set.
  const readWallets = wallet ? [wallet] : query.data?.associatedWallets ?? [];
  const rows = positions.map((position, index) => {
    if (candidateValues) {
      const valuation = candidateValues[index];
      return {
        asset: { ...position.asset, priceUsd: valuation?.priceUsd == null ? null : Number(valuation.priceUsd), change: null },
        change: null, quantity: position.uiAmount, network: query.data?.cluster ?? "devnet",
        value: valuation ? Number(valuation.valueUsd) : null, valuationLastKnown: false, valuationAt: null,
        tokenAccounts: positionAccounts(query.data?.tokenAccounts, readWallets, position.asset.mint),
      };
    }
    const multiplierExpired = mainnet && position.multiplierChangeAt !== undefined && now >= position.multiplierChangeAt;
    // One exact-identity market observation feeds valuation, logos and the
    // 24h reference change; no position issues its own market request.
    const current = mainnet ? compatibleMarketAsset(position, observation(market.data, position.asset.id)) : undefined;
    const retained = mainnet ? compatibleMarketAsset(position, observation(retainedMarket, position.asset.id)) : undefined;
    const currentValuation = multiplierExpired ? null : compatibleMarketValuation(position, current);
    const retainedValuation = multiplierExpired || currentValuation ? null : compatibleMarketValuation(position, retained);
    const valuation = currentValuation ?? retainedValuation;
    const marketAsset = currentValuation ? current : retainedValuation ? retained : current ?? retained;
    const price = mainnet ? multiplierExpired ? null : valuation?.price ?? position.indicativePriceUsd ?? null : prices.get(position.asset.id) ?? null;
    const network = query.data?.cluster ?? "devnet";
    // A one-minute TTL gap is ordinary; "last known" is surfaced only when the
    // normal display retention is exceeded or the market refresh failed.
    const valuationAge = observationAge(valuation?.observedAt ?? null);
    const lastKnown = lastKnownValuation({ stale: valuation?.stale === true, ageMs: valuationAge,
      retained: retainedValuation !== null, failed: market.isError, retentionMs: marketRetentionMs });
    return { asset: { ...position.asset, logo: marketAsset?.imageUrl ?? position.asset.logo ?? null, priceUsd: price, change: null },
      change: positionMarketChange(position, marketAsset, valuation), quantity: position.uiAmount, network,
      value: mainnet ? multiplierExpired ? null : valuation?.value ?? position.indicativeValueUsd ?? null : holdingsState === "stale" ? null : estimatedValue(position, price),
      valuationLastKnown: lastKnown,
      valuationAt: valuation?.observedAt ?? null,
      tokenAccounts: positionAccounts(query.data?.tokenAccounts, readWallets, position.asset.mint) };
  });
  const state = mainnet && holdingsState === "holdings" && positions.some(position => position.multiplierChangeAt !== undefined && now >= position.multiplierChangeAt) ? "stale" : holdingsState;
  const staleTimes = rows.filter(row => row.valuationLastKnown).map(row => row.valuationAt).filter((at): at is number => at !== null);
  const lastKnown = rows.some(row => row.valuationLastKnown) ? { at: staleTimes.length ? Math.min(...staleTimes) : null } : undefined;
  function refresh() {
    if (mainnetReads && !wallet) {
      if (state === "unavailable") void client.invalidateQueries({ queryKey: associationOptions.queryKey, exact: true });
      return;
    }
    void refreshPortfolio(client, wallet).catch(() => undefined);
    if (mainnet && positions.length > 0 && candidateValues === undefined) void refreshMarketData(client).catch(() => undefined);
  }
  return { query, state, mainnet, rows, refresh, retry: mainnetReads ? refresh : query.refetch, total: candidateValues ? totalJupiterPositionValues(candidateValues) : estimatedTotal(rows.map(row => row.value)), lastKnown, now } as const;
}
