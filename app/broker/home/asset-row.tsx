import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import type { MarketChange } from "@/lib/portfolio/view.mts";
import FinancialChange from "../financial-change";
import MarketChangeValue from "../market-change";
import AssetIdentity, { type AssetIdentityValue } from "../asset-identity";

export interface AssetRowProps {
  href: string;
  asset: AssetIdentityValue;
  value: number | null;
  quantity?: string;
  valueText?: string;
  changeValue?: string | null;
  /** Per-share price with the 24h market change; positions only. */
  price?: { value: number | null; change: MarketChange | null };
  scopeLabel?: string;
  /** Accessible description announced when the value is unavailable. */
  unavailableDescription: string;
  /** The displayed value is a compatible but aged last-known valuation. */
  valuationStale?: boolean;
}

/** Compact, navigable asset row shared by positions and market exploration. */
export default function AssetRow({ href, asset, value, quantity, valueText, changeValue, price, scopeLabel, unavailableDescription, valuationStale }: AssetRowProps) {
  const { t, currency } = getI18n();
  return (
    <Link className="home-row" data-variant={price ? "position" : undefined} href={href}>
      <AssetIdentity asset={asset} />
      <span className="home-row__amounts">
        {price ? (
          <span className="home-row__price">
            {price.value == null ? (
              <span className="home-row__priceValue" data-state="unavailable">
                <span aria-hidden="true">—</span>
                <span className="ds-visually-hidden">{unavailableDescription}</span>
              </span>
            ) : (
              <>
                <span className="home-row__priceValue">{currency(price.value)}</span>
                <MarketChangeValue change={price.change} className="home-row__change" />
              </>
            )}
          </span>
        ) : null}
        {value === null ? (
          <span className="home-row__value" data-state="unavailable">
            <span aria-hidden="true">—</span>
            <span className="ds-visually-hidden">{unavailableDescription}</span>
          </span>
        ) : (
          <span className="home-row__value">
            {valueText ?? currency(value)}
            {valuationStale ? <span className="ds-visually-hidden"> {t("home.invested.lastKnown")}</span> : null}
          </span>
        )}
        {changeValue !== undefined ? <span className="home-row__quantity"><FinancialChange value={changeValue} /></span> : null}
        {scopeLabel ? <span className="ds-visually-hidden">{scopeLabel}</span> : null}
        {quantity ? (
          <span className="home-row__quantity">
            <span className="ds-visually-hidden">{t("broker.table.quantity")}: </span>
            {quantity}
          </span>
        ) : null}
      </span>
    </Link>
  );
}
