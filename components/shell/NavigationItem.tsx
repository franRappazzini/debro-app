"use client";

import Link from "next/link";
import ShellIcon from "./icon";
import type { ShellNavigationEntry } from "./navigation.mts";

export interface NavigationItemProps {
  entry: ShellNavigationEntry;
  active: boolean;
}

/**
 * One sidebar destination. A real link keeps route semantics and `aria-current`;
 * an unavailable destination stays a disabled button, named by its label and
 * marked busy by the native disabled state rather than a bare tooltip. Whether
 * the label is visible is decided in CSS from the rail state, so the accessible
 * name and the native tooltip survive in the 64px collapsed rail.
 */
export default function NavigationItem({ entry, active }: NavigationItemProps) {
  const label = <span className="shell-nav__label">{entry.label}</span>;

  return (
    <li className="shell-nav__row">
      {entry.href === null ? (
        <button type="button" className="shell-nav__item" disabled title={entry.label}>
          <ShellIcon name={entry.icon} size={20} className="shell-nav__icon" />
          {label}
        </button>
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
