import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import AssetIdentity, { type AssetIdentityValue } from "../asset-identity";

export interface AssetRowProps {
  href: string;
  asset: AssetIdentityValue;
  value: number | null;
  quantity?: string;
}

/** Compact, navigable asset row shared by positions and market exploration. */
export default function AssetRow({ href, asset, value, quantity }: AssetRowProps) {
  const { t, currency } = getI18n();
  return (
    <Link className="home-row" href={href}>
      <AssetIdentity asset={asset} />
      <span className="home-row__amounts">
        <span className="home-row__value">{value === null ? t("broker.unavailable") : currency(value)}</span>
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
