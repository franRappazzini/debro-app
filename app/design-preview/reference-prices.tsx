"use client";
import { useEffect, useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { referencePriceExpiry, referencePriceMs } from "@/lib/xstocks/view.mts";
import type { PriceIdentity, ReferenceQuote } from "@/lib/xstocks/prices.mts";

type DisplayQuote = ReferenceQuote & { expiresAt: number };
export function useReferencePrices(assets: readonly PriceIdentity[], version: number | null) {
  const identities = JSON.stringify(assets.map(({ id, issuerId, ticker, mint }) => ({ id, issuerId, ticker, mint })));
  const [state, setState] = useState<{ version: number | null; quotes: Map<string, DisplayQuote> }>({ version: null, quotes: new Map() });
  const [now, setNow] = useState(0);
  useEffect(() => {
    const expected = JSON.parse(identities) as PriceIdentity[];
    if (!expected.length) return;
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const params = new URLSearchParams(expected.map(asset => ["asset", asset.id]));
        const response = await fetch(`/api/assets/prices?${params}`, { credentials: "same-origin", cache: "no-store", signal: controller.signal });
        if (!response.ok) return;
        const payload = await response.json();
        if (payload.currency !== "USD" || payload.indicative !== true || !Number.isFinite(payload.checkedAt) || !Array.isArray(payload.quotes)) return;
        const quotes = payload.quotes.filter((quote: ReferenceQuote) => expected.some(asset =>
          asset.id === quote.id && asset.issuerId === quote.issuerId && asset.mint === quote.mint && asset.ticker === quote.ticker) &&
          (quote.priceUsd === null || typeof quote.priceUsd === "number" && Number.isFinite(quote.priceUsd) && quote.priceUsd >= 0) &&
          (quote.receivedAt === null || typeof quote.receivedAt === "number" && Number.isFinite(quote.receivedAt)));
        if (controller.signal.aborted) return;
        const clientNow = Date.now();
        setNow(clientNow);
        setState(previous => {
          const merged = new Map(previous.version === version ? previous.quotes : []);
          for (const quote of quotes) {
            merged.set(quote.id, { ...quote, expiresAt: referencePriceExpiry(quote.receivedAt, payload.checkedAt, clientNow) });
          }
          return { version, quotes: merged };
        });
      } catch { /* Asset metadata remains usable if price lookup fails. */ }
      finally { loading = false; }
    }
    void load();
    const refresh = setInterval(() => { void load(); }, referencePriceMs);
    const clock = setInterval(() => setNow(Date.now()), 1_000);
    return () => { controller.abort(); clearInterval(refresh); clearInterval(clock); };
  }, [identities, version]);
  return new Map([...state.quotes].filter(([, quote]) => state.version === version && quote.receivedAt !== null &&
    now < quote.expiresAt).map(([id, quote]) => [id, quote.priceUsd]));
}
export default function ReferencePrice({ asset, version }: { asset: PriceIdentity; version: number | null }) {
  const prices = useReferencePrices([asset], version);
  const { t, currency } = getI18n();
  const price = prices.get(asset.id);
  return <strong>{price == null ? t("broker.unavailable") : currency(price)}</strong>;
}
