"use client";

import type { ReactNode } from "react";
import { cx } from "./cx";
import IconButton from "./IconButton";

export interface PaginationProps {
  /** Localized result range, e.g. `1–25 of 142 assets`. */
  summary: ReactNode;
  /** Localized current/total page indicator, e.g. `1 / 6`. */
  status: ReactNode;
  previousLabel: string;
  nextLabel: string;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  /** Hide the circular controls and page indicator for single-page results. */
  showControls?: boolean;
  className?: string;
}

/** Compact pager row. Labels and copy come from the consumer. */
export default function Pagination({
  summary,
  status,
  previousLabel,
  nextLabel,
  canPrevious,
  canNext,
  onPrevious,
  onNext,
  showControls = true,
  className,
}: PaginationProps) {
  return (
    <div className={cx("ds-pagination", className)}>
      <p className="ds-pagination__summary" role="status">
        {summary}
      </p>
      {showControls ? (
        <div className="ds-pagination__controls">
          <IconButton
            icon="chevron-left"
            label={previousLabel}
            size="sm"
            disabled={!canPrevious}
            onClick={onPrevious}
          />
          <span className="ds-pagination__status">{status}</span>
          <IconButton icon="chevron-right" label={nextLabel} size="sm" disabled={!canNext} onClick={onNext} />
        </div>
      ) : null}
    </div>
  );
}
