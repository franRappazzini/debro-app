"use client";

import { getI18n } from "@/lib/i18n/index.mts";
import NavigationItem from "./NavigationItem";
import ShellIcon from "./icon";
import type { ShellNavigationEntry } from "./navigation.mts";

export interface AppSidebarProps {
  navigation: readonly ShellNavigationEntry[];
  active: string | null;
  /** Resolved rail state, used only for the toggle's accessible state. */
  expanded: boolean;
  onToggle: () => void;
}

/**
 * Desktop/tablet vertical navigation. Sticky beneath the header and inside the
 * layout column, so it stays reachable while main content scrolls without its
 * own scroll container. The collapse/expand control sits at the bottom; its
 * chevron and label swap is CSS-only so no extra client state is required.
 */
export default function AppSidebar({ navigation, active, expanded, onToggle }: AppSidebarProps) {
  const { t } = getI18n();
  const navLabel = t("broker.nav.label");
  const toggleLabel = t(expanded ? "broker.nav.collapse" : "broker.nav.expand");
  return (
    <aside className="shell-sidebar">
      <nav id="shell-navigation" className="shell-sidebar__nav" aria-label={navLabel}>
        <ul className="shell-nav">
          {navigation.map((entry) => (
            <NavigationItem
              key={entry.id}
              entry={entry}
              active={active === entry.id}
            />
          ))}
        </ul>
      </nav>
      <div className="shell-sidebar__footer">
        <button
          type="button"
          className="shell-nav__item shell-sidebar__toggle"
          aria-expanded={expanded}
          aria-controls="shell-navigation"
          title={toggleLabel}
          onClick={onToggle}
        >
          <ShellIcon name="chevron-left" size={20} className="shell-nav__icon shell-sidebar__chevron-expanded" />
          <ShellIcon name="chevron-right" size={20} className="shell-nav__icon shell-sidebar__chevron-collapsed" />
          <span className="shell-nav__label">
            <span className="shell-sidebar__label-expanded">{t("broker.nav.collapse")}</span>
            <span className="shell-sidebar__label-collapsed">{t("broker.nav.expand")}</span>
          </span>
        </button>
      </div>
    </aside>
  );
}
