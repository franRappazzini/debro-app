"use client";

import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import ShellIcon from "./icon";
import type { ShellNavigationEntry } from "./navigation.mts";

export interface MobileNavigationProps {
  navigation: readonly ShellNavigationEntry[];
  active: string | null;
}

/**
 * Bottom navigation for the mobile shell: equal-width destinations (including
 * the unavailable one), 20px icons, 13px labels and a neutral surface. The
 * active item adds a high-contrast top indicator plus weight, so it never relies
 * on a pastel fill alone.
 */
export default function MobileNavigation({ navigation, active }: MobileNavigationProps) {
  const { t } = getI18n();
  return (
    <nav className="shell-mobile-nav" aria-label={t("broker.nav.label")}>
      <ul>
        {navigation.map((entry) => {
          const activeItem = active === entry.id;
          const content = (
            <>
              <ShellIcon name={entry.icon} size={20} />
              <span className="shell-mobile-nav__label">{entry.label}</span>
            </>
          );
          return (
            <li key={entry.id}>
              {entry.href === null ? (
                <button type="button" disabled title={entry.status ? `${entry.label} · ${entry.status}` : entry.label}>
                  {content}
                </button>
              ) : (
                <Link
                  href={entry.href}
                  aria-current={activeItem ? "page" : undefined}
                  data-active={activeItem ? "true" : undefined}
                >
                  {content}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
