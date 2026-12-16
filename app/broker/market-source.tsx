import { getI18n } from "@/lib/i18n/index.mts";
import type { MarketDataResult } from "@/lib/market-data/contract.mts";

type Provider = MarketDataResult["provider"];

export function MarketSource({ provider, className }: { provider?: Provider; className?: string }) {
  const { t } = getI18n();
  const jupiter = provider === "jupiter";
  return <a className={className} href={jupiter ? "https://jup.ag/" : "https://www.coingecko.com/"} target="_blank" rel="noopener noreferrer">
    {t(jupiter ? "market.jupiter.source" : "market.source")}
  </a>;
}

export function marketSourceNote(provider?: Provider) {
  return getI18n().t(provider === "jupiter" ? "market.jupiter.note" : "market.note");
}
