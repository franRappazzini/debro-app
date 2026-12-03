"use client";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { portfolioOptions } from "@/lib/data/portfolio.mts";
import { estimatedTotal, estimatedValue, portfolioState } from "@/lib/portfolio/view.mts";
import { useReferencePrices } from "./reference-prices";

// Home and Portfolio observe the same session-owned query and presentation rules.
export function usePortfolio() {
  const query = useQuery(portfolioOptions);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 1_000);
    window.addEventListener("focus", update);
    return () => { clearInterval(timer); window.removeEventListener("focus", update); };
  }, []);
  const state = portfolioState(query.data, query.isError, now);
  const positions = query.data?.positions ?? [];
  const prices = useReferencePrices(query.data?.cluster === "mainnet" ? [] : positions.map(position => position.asset));
  const rows = positions.map(position => {
    const price = prices.get(position.asset.id) ?? null;
    return { asset: { ...position.asset, priceUsd: price, change: null }, quantity: position.uiAmount, network: query.data?.cluster,
      value: state === "stale" ? null : estimatedValue(position, price) };
  });
  const mainnet = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || query.data?.cluster === "mainnet";
  return { query, state, mainnet, rows, total: estimatedTotal(rows.map(row => row.value)) } as const;
}
