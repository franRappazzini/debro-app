"use client";

import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";

export interface AppHeaderProps {
  /** Existing global asset search control, rendered by the page shell. */
  search: React.ReactNode;
  /** Existing account control, rendered by the page shell. */
  account: React.ReactNode;
  /** Optional environment indicator shown beside the brand. */
  badge?: React.ReactNode;
}

/**
 * 56px header on the neutral application background. The compact brand icon and
 * the horizontal wordmark are both official originals; CSS chooses which is
 * visible from the sidebar collapse state, so nothing remounts or loses state.
 * The search control collapses to its icon at the mobile breakpoint.
 */
export default function AppHeader({ search, account, badge }: AppHeaderProps) {
  const { t } = getI18n();
  return (
    <header className="broker-header shell-header">
      <div className="shell-header__lead">
        <Link href="/" aria-label={t("brand.name")} className="shell-header__brand">
          <span className="shell-header__logo" aria-hidden="true" />
          <span className="shell-header__mark" aria-hidden="true" />
        </Link>
        {badge}
      </div>
      <div className="shell-header__search">{search}</div>
      <div className="shell-header__actions">{account}</div>
    </header>
  );
}
