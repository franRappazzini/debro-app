"use client";

import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import AppFooter from "./AppFooter";
import AppHeader from "./AppHeader";
import AppSidebar from "./AppSidebar";
import MobileNavigation from "./MobileNavigation";
import {
  activeNavigation,
  breakpointForWidth,
  defaultCollapsed,
  localizeNavigation,
  mobileNavigation,
  readSidebarPreference,
  restoredOverride,
  retainedOverride,
  sidebarAttribute,
  writeSidebarPreference,
  type ShellSidebarOverride,
} from "./navigation.mts";

// Apply the stored rail choice before paint on the client; the server has no
// storage, so it falls back to a plain effect there to avoid React's warning.
const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Accessing localStorage itself can throw when storage is blocked by policy. */
function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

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
  /** Optional environment indicator beside the brand. */
  badge?: React.ReactNode;
  /** Existing page-level operator notice (demo/workspace scope). */
  notice?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Shared application structure: header, desktop sidebar and main content area.
 *
 * Responsive widths are owned by CSS, so server and first client render agree
 * visually and nothing flashes. JavaScript tracks only an explicit user override
 * (`null` = follow the breakpoint default): it survives App Router navigation
 * because the layout stays mounted, and it is dropped when the breakpoint
 * changes. The last explicit choice is also remembered in browser-local storage
 * (never an account, cookie or API write) and adopted once after hydration, so
 * a reload restores the rail state without changing the responsive defaults.
 * Both navigation surfaces remain in the tree and CSS shows exactly one, so
 * resizing never remounts page content or resets page state.
 */
export default function ApplicationShell({ search, account, badge, notice, children }: ApplicationShellProps) {
  const pathname = usePathname();
  const { t } = getI18n();
  const active = activeNavigation(pathname);
  const width = useSyncExternalStore(subscribe, viewportWidth, serverWidth);
  const breakpoint = breakpointForWidth(width);

  const [override, setOverride] = useState<ShellSidebarOverride | null>(null);
  const [trackedBreakpoint, setTrackedBreakpoint] = useState(breakpoint);
  const [restoredPreference, setRestoredPreference] = useState(false);

  // An explicit choice belongs to the breakpoint it was made at. Adjust state
  // during render (React's documented pattern) so crossing a breakpoint drops
  // the stale override and returning later starts from that breakpoint's
  // default instead of resurrecting it (1440 collapsed -> 1024 -> 1440 open).
  if (trackedBreakpoint !== breakpoint) {
    setTrackedBreakpoint(breakpoint);
    setOverride(null);
  }

  // Adopt the browser-local rail choice once, after hydration, and only once
  // the width store reports the real viewport: the SSR snapshot is always the
  // 1280px desktop width, so on a narrow viewport the choice must wait for the
  // breakpoint to settle or it would be adopted for the wrong breakpoint and
  // dropped immediately. The mobile shell has no rail, so the stored choice is
  // left untouched until the first desktop/tablet breakpoint of the session.
  // The layout effect applies it before the next paint.
  useBrowserLayoutEffect(() => {
    if (restoredPreference) return;
    const actual = breakpointForWidth(window.innerWidth);
    if (actual === "mobile" || actual !== breakpoint) return;
    setRestoredPreference(true);
    const restored = restoredOverride(readSidebarPreference(browserStorage()), actual);
    if (restored) setOverride(restored);
  }, [breakpoint, restoredPreference]);

  const manual = retainedOverride(override, breakpoint)?.value ?? null;
  const collapsed = manual ?? defaultCollapsed(breakpoint);

  const onToggle = useCallback(() => {
    const next = !collapsed;
    setOverride({ value: next, at: breakpoint });
    // The rail only exists on desktop/tablet; never persist a mobile drawer state.
    if (breakpoint !== "mobile") writeSidebarPreference(browserStorage(), next);
  }, [collapsed, breakpoint]);

  const navigation = localizeNavigation(t);
  const mobile = mobileNavigation(navigation);

  return (
    <div className="broker-shell shell" data-sidebar={sidebarAttribute(manual)}>
      <a className="skip-link" href="#main-content">
        {t("accessibility.skipToContent")}
      </a>
      <AppHeader search={search} account={account} badge={badge} />
      <div className="shell-body">
        <AppSidebar navigation={navigation} active={active} expanded={!collapsed} onToggle={onToggle} />
        <div className="shell-content">
          {notice}
          {children}
          <AppFooter />
        </div>
      </div>
      <MobileNavigation navigation={mobile} active={active} />
    </div>
  );
}
