"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import AppHeader from "./AppHeader";
import AppSidebar from "./AppSidebar";
import MobileNavigation from "./MobileNavigation";
import {
  activeNavigation,
  breakpointForWidth,
  defaultCollapsed,
  localizeNavigation,
  sidebarAttribute,
  type ShellBreakpoint,
} from "./navigation.mts";

function subscribe(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function viewportWidth() {
  return window.innerWidth;
}

/** The SSR/first-client snapshot matches the expanded desktop default. */
function serverWidth() {
  return 1280;
}

export interface ApplicationShellProps {
  /** Existing global asset search control. */
  search: React.ReactNode;
  /** Existing account control. */
  account: React.ReactNode;
  /** Existing page-level operator notice (demo/workspace scope). */
  notice?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Shared application structure: header, desktop sidebar and main content area.
 *
 * Responsive widths are owned by CSS, so server and first client render agree
 * visually and nothing flashes. JavaScript tracks only an explicit user override
 * (`null` = follow the breakpoint default) in memory: it survives App Router
 * navigation because the layout stays mounted, and it is dropped when the
 * breakpoint changes. Nothing is persisted to storage, a cookie or an account.
 * Both navigation surfaces remain in the tree and CSS shows exactly one, so
 * resizing never remounts page content or resets page state.
 */
export default function ApplicationShell({ search, account, notice, children }: ApplicationShellProps) {
  const pathname = usePathname();
  const { t } = getI18n();
  const active = activeNavigation(pathname);
  const width = useSyncExternalStore(subscribe, viewportWidth, serverWidth);

  const [override, setOverride] = useState<{ value: boolean; at: ShellBreakpoint } | null>(null);

  const breakpoint = breakpointForWidth(width);
  const manual = override !== null && override.at === breakpoint ? override.value : null;
  const collapsed = manual ?? defaultCollapsed(breakpoint);

  const onToggle = useCallback(() => {
    setOverride({ value: !collapsed, at: breakpoint });
  }, [collapsed, breakpoint]);

  const navigation = localizeNavigation(t);

  return (
    <div className="broker-shell shell" data-sidebar={sidebarAttribute(manual)}>
      <a className="skip-link" href="#main-content">
        {t("accessibility.skipToContent")}
      </a>
      <AppHeader search={search} account={account} />
      <div className="shell-body">
        <AppSidebar navigation={navigation} active={active} expanded={!collapsed} onToggle={onToggle} />
        <div className="shell-content">
          {notice}
          {children}
        </div>
      </div>
      <MobileNavigation navigation={navigation} active={active} />
    </div>
  );
}
