"use client";

import SegmentedControl from "./SegmentedControl";
import { cx } from "./cx";
import { segmentToneClass, type TradeSide } from "./buy-sell.mts";

export type { TradeSide } from "./buy-sell.mts";

export interface BuySellSelectorProps {
  value: TradeSide;
  onChange: (side: TradeSide) => void;
  buyLabel: string;
  sellLabel: string;
  /** Accessible name for the group. */
  label: string;
  className?: string;
  disabled?: boolean;
}

/**
 * Presentational composition of the generic SegmentedControl.
 * It never quotes, enables trading or constructs an order.
 */
export default function BuySellSelector({
  value,
  onChange,
  buyLabel,
  sellLabel,
  label,
  className,
  disabled = false,
}: BuySellSelectorProps) {
  return (
    <SegmentedControl<TradeSide>
      className={cx("ds-segmented--buy-sell", className)}
      label={label}
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={[
        { value: "buy", label: buyLabel, className: segmentToneClass("buy") },
        { value: "sell", label: sellLabel, className: segmentToneClass("sell") },
      ]}
    />
  );
}
