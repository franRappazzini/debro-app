import type { ReactNode } from "react";
import { cx } from "./cx";

export type SortDirection = "ascending" | "descending";

export interface SortableColumnHeaderProps {
  label: ReactNode;
  /** Sort key emitted when this header is activated. */
  sortKey: string;
  /** Currently sorted key, or undefined when nothing is sorted. */
  activeKey?: string;
  direction?: SortDirection;
  onSort: (key: string) => void;
  align?: "left" | "right";
  /** Localized accessible name for the button; copy stays in the consumer. */
  ariaLabel: string;
}

/**
 * Sortable table header control. Only the active column shows an arrow; every
 * sortable header keeps a visible native button and keyboard focus.
 */
export default function SortableColumnHeader({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
  align = "left",
  ariaLabel,
}: SortableColumnHeaderProps) {
  const active = activeKey === sortKey;
  return (
    <button
      type="button"
      className={cx("ds-sortable-header", align === "right" && "ds-sortable-header--right")}
      onClick={() => onSort(sortKey)}
      aria-label={ariaLabel}
    >
      <span>{label}</span>
      {active ? (
        <span className="ds-sortable-header__arrow" aria-hidden="true">
          {direction === "descending" ? "↓" : "↑"}
        </span>
      ) : null}
    </button>
  );
}
