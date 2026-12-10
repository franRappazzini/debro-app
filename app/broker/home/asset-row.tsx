import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import FinancialChange from "../financial-change";
import AssetIdentity, { type AssetIdentityValue } from "../asset-identity";

export interface AssetRowProps {
  href: string;
  asset: AssetIdentityValue;
  value: number | null;
  quantity?: string;
  valueText?: string;
  changeValue?: string | null;
  scopeLabel?: string;
  /** Accessible description announced when the value is unavailable. */
  unavailableDescription: string;
}

/** Compact, navigable asset row shared by positions and market exploration. */
export default function AssetRow({ href, asset, value, quantity, valueText, changeValue, scopeLabel, unavailableDescription }: AssetRowProps) {
  const { t, currency } = getI18n();
  return (
    <Link className="home-row" href={href}>
      <AssetIdentity asset={asset} />
      <span className="home-row__amounts">
        {value === null ? (
          <span className="home-row__value" data-state="unavailable">
            <span aria-hidden="true">—</span>
            <span className="ds-visually-hidden">{unavailableDescription}</span>
          </span>
        ) : (
          <span className="home-row__value">{valueText ?? currency(value)}</span>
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
