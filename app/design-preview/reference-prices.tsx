"use client";
import { useEffect, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { priceOptions, currentPrice, priceClock } from "@/lib/data/prices.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import type { PriceIdentity } from "@/lib/xstocks/prices.mts";

export function useReferencePrices(assets: readonly PriceIdentity[]) {
  const client = useQueryClient();
  const results = useQueries({ queries: assets.map(asset => priceOptions(client, asset)) });
  const [, tick] = useState(0);
  const now = priceClock();
  const nextExpiry = Math.min(...results.map(result => result.data?.expiresAt ?? Infinity).filter(expiry => expiry > now));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timeout = setTimeout(() => tick(value => value + 1), Math.max(0, nextExpiry - priceClock()));
    return () => clearTimeout(timeout);
  }, [nextExpiry]);
  useEffect(() => {
    const update = () => tick(value => value + 1);
    const visible = () => { if (document.visibilityState === "visible") update(); };
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", visible);
    return () => { window.removeEventListener("focus", update); document.removeEventListener("visibilitychange", visible); };
  }, []);
  return new Map(assets.map((asset, index) => [asset.id, currentPrice(results[index].data, now)]));
}
export default function ReferencePrice({ asset }: { asset: PriceIdentity }) {
  const prices = useReferencePrices([asset]);
  const { t, currency } = getI18n();
  const price = prices.get(asset.id);
  return <strong>{price == null ? t("broker.unavailable") : currency(price)}</strong>;
}
