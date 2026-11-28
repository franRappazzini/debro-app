"use client";
import { useEffect, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { priceOptions, currentPrice, priceClock, priceFreshness, type DisplayQuote, type PriceFreshness } from "@/lib/data/prices.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import type { PriceIdentity } from "@/lib/xstocks/prices.mts";
import type { PriceSource } from "@/lib/xstocks/view.mts";

export type PriceView = { priceUsd: number | null; freshness: PriceFreshness; ageMs: number | null; source: PriceSource | null };
type Translator = ReturnType<typeof getI18n>;

export function priceAgeLabel(plural: Translator["plural"], ageMs: number) {
  const seconds = Math.max(0, Math.floor(ageMs / 1_000));
  if (seconds < 60) return plural("broker.price.age.seconds", seconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return plural("broker.price.age.minutes", minutes);
  return plural("broker.price.age.hours", Math.floor(minutes / 60));
}
function sourceLabel(t: Translator["t"], source: PriceSource | null) {
  return source ? t(`broker.price.source.${source}`) : t("broker.price.source.unknown");
}
export function priceViewNote(view: PriceView | undefined) {
  if (!view || view.freshness !== "stale" || view.priceUsd === null || view.ageMs === null) return undefined;
  const { t, plural } = getI18n();
  return `${t("broker.price.stale")} · ${priceAgeLabel(plural, view.ageMs)} · ${sourceLabel(t, view.source)}`;
}
export function usePriceViews(assets: readonly PriceIdentity[]) {
  const client = useQueryClient();
  const results = useQueries({ queries: assets.map(asset => priceOptions(client, asset)) });
  const [, tick] = useState(0);
  const now = priceClock();
  const deadlines = results.flatMap(result => result.data
    ? [result.data.expiresAt, result.data.staleUntil ?? result.data.expiresAt].filter(deadline => deadline > now) : []);
  const nextExpiry = Math.min(...deadlines, Infinity);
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
  return new Map(assets.map((asset, index) => {
    const data: DisplayQuote | null | undefined = results[index].data;
    const view: PriceView = {
      priceUsd: currentPrice(data, now), freshness: priceFreshness(data, now),
      ageMs: data?.receivedAt === null || data?.receivedAt === undefined ? null : Math.max(0, now - data.receivedAt),
      source: data?.source ?? null,
    };
    return [asset.id, view] as const;
  }));
}
export function useReferencePrices(assets: readonly PriceIdentity[]) {
  const views = usePriceViews(assets);
  return new Map(Array.from(views, ([id, view]) => [id, view.priceUsd] as const));
}
export function PriceAnnotation({ view }: { view: PriceView | undefined }) {
  const note = priceViewNote(view);
  return note ? <span className="broker-secondary broker-stalePrice" role="status">{note}</span> : null;
}
export default function ReferencePrice({ asset }: { asset: PriceIdentity }) {
  const views = usePriceViews([asset]);
  const view = views.get(asset.id);
  const { t, currency } = getI18n();
  return <><strong>{view?.priceUsd == null ? t("broker.unavailable") : currency(view.priceUsd)}</strong><PriceAnnotation view={view} /></>;
}
