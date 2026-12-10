"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import ShellIcon from "./icon";
import type { ShellNavigationEntry } from "./navigation.mts";

export interface NavigationItemProps {
  entry: ShellNavigationEntry;
  active: boolean;
}

interface TooltipAnchor {
  top: number;
  left: number;
}

/**
 * One sidebar destination. A real link keeps route semantics and `aria-current`;
 * an unavailable destination stays a non-navigating button marked
 * `aria-disabled` instead of natively disabled, so it remains hoverable and
 * keyboard focusable and its "Coming soon" explanation is reachable by mouse,
 * keyboard and screen reader. The explanation floats in a fixed layer so the
 * scrollable rail can never clip it, and whether the label is visible is still
 * decided in CSS from the rail state.
 */
export default function NavigationItem({ entry, active }: NavigationItemProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [tooltip, setTooltip] = useState<TooltipAnchor | null>(null);
  const tooltipId = `shell-nav-${entry.id}-tooltip`;
  const label = <span className="shell-nav__label">{entry.label}</span>;
  const hint = entry.status ? `${entry.label} · ${entry.status}` : entry.label;

  const showTooltip = () => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    setTooltip({ top: rect.top + rect.height / 2, left: rect.right + 8 });
  };

  return (
    <li className="shell-nav__row">
      {entry.href === null ? (
        <>
          <button
            ref={trigger}
            type="button"
            className="shell-nav__item"
            aria-disabled="true"
            aria-describedby={tooltipId}
            onMouseEnter={showTooltip}
            onMouseLeave={() => setTooltip(null)}
            onFocus={showTooltip}
            onBlur={() => setTooltip(null)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setTooltip(null);
            }}
          >
            <ShellIcon name={entry.icon} size={20} className="shell-nav__icon" />
            {label}
          </button>
          <span
            id={tooltipId}
            role="tooltip"
            className="shell-nav__tooltip"
            data-visible={tooltip ? "true" : undefined}
            style={tooltip ?? undefined}
          >
            {hint}
          </span>
        </>
      ) : (
        <Link
          href={entry.href}
          className="shell-nav__item"
          aria-current={active ? "page" : undefined}
          data-active={active ? "true" : undefined}
          title={entry.label}
        >
          <span className="shell-nav__indicator" aria-hidden="true" />
          <ShellIcon name={entry.icon} size={20} className="shell-nav__icon" />
          {label}
        </Link>
      )}
    </li>
  );
}
