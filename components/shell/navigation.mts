export type ShellIconName =
  | "home"
  | "discover"
  | "portfolio"
  | "watchlist"
  | "futures"
  | "search"
  | "account"
  | "chevron-left"
  | "chevron-right";

export type ShellNavigationId = "home" | "discover" | "portfolio" | "watchlist" | "futures";

type ShellMessageKey =
  | "broker.nav.home"
  | "broker.nav.discover"
  | "broker.nav.portfolio"
  | "broker.nav.watchlist"
  | "broker.nav.futures"
  | "broker.comingSoon";

/**
 * One typed navigation configuration shared by the desktop sidebar and the
 * mobile bottom navigation. Destinations, labels and availability are the
 * existing broker routes; this module never invents a route.
 */
export interface ShellNavigationItem {
  readonly id: ShellNavigationId;
  /** Broker destination, or null while the destination is not available yet. */
  readonly href: string | null;
  /** i18n message key resolved by the consumer. */
  readonly label: ShellMessageKey;
  readonly icon: ShellIconName;
  /** Why an unavailable destination cannot be opened yet. */
  readonly status?: "coming-soon";
  /** Sidebar-only destination; the mobile bottom bar keeps its current slots. */
  readonly desktopOnly?: boolean;
}

export const shellNavigation: readonly ShellNavigationItem[] = [
  { id: "home", href: "/", label: "broker.nav.home", icon: "home" },
  { id: "discover", href: "/discover", label: "broker.nav.discover", icon: "discover" },
  { id: "portfolio", href: "/portfolio", label: "broker.nav.portfolio", icon: "portfolio" },
  {
    id: "watchlist",
    href: null,
    label: "broker.nav.watchlist",
    icon: "watchlist",
    status: "coming-soon",
    desktopOnly: true,
  },
  // Placeholder only: no route, link or trading surface exists for Futures.
  {
    id: "futures",
    href: null,
    label: "broker.nav.futures",
    icon: "futures",
    status: "coming-soon",
  },
];

/** Localized entry ready for rendering; produced once by the shell. */
export interface ShellNavigationEntry {
  readonly id: ShellNavigationId;
  readonly href: string | null;
  readonly label: string;
  readonly icon: ShellIconName;
  /** Localized explanation for an unavailable destination. */
  readonly status?: string;
  readonly desktopOnly?: boolean;
}

export function localizeNavigation(t: (key: ShellMessageKey) => string): readonly ShellNavigationEntry[] {
  return shellNavigation.map((item) => ({
    id: item.id,
    href: item.href,
    label: t(item.label),
    icon: item.icon,
    status: item.status ? t("broker.comingSoon") : undefined,
    desktopOnly: item.desktopOnly,
  }));
}

/** The mobile bottom bar omits sidebar-only destinations. */
export function mobileNavigation(entries: readonly ShellNavigationEntry[]): readonly ShellNavigationEntry[] {
  return entries.filter((entry) => entry.desktopOnly !== true);
}

/**
 * Exact-path matching: an asset detail page is not one of the principal
 * destinations, so no sidebar item is marked current there.
 */
export function activeNavigation(pathname: string): ShellNavigationId | null {
  return shellNavigation.find((item) => item.href !== null && item.href === pathname)?.id ?? null;
}

export type ShellBreakpoint = "mobile" | "compact" | "expanded";

/** 900px and below is the mobile shell; 901-1279 starts compact. */
export function breakpointForWidth(width: number): ShellBreakpoint {
  if (!Number.isFinite(width)) return "mobile";
  if (width <= 900) return "mobile";
  if (width < 1280) return "compact";
  return "expanded";
}

/** Default sidebar state per breakpoint; only 1280px and above is open. */
export function defaultCollapsed(breakpoint: ShellBreakpoint): boolean {
  return breakpoint !== "expanded";
}

/** Presentation attribute for CSS; absent means "use the breakpoint default". */
export function sidebarAttribute(override: boolean | null): "collapsed" | "expanded" | undefined {
  if (override === null) return undefined;
  return override ? "collapsed" : "expanded";
}

/** An explicit rail choice, remembered together with the breakpoint it was made at. */
export interface ShellSidebarOverride {
  readonly value: boolean;
  readonly at: ShellBreakpoint;
}

/**
 * An explicit choice only applies to the breakpoint it was made at. Once the
 * viewport crosses a breakpoint the override is discarded, so returning to the
 * original width later starts from that breakpoint's default instead of
 * resurrecting an obsolete override (e.g. collapsed at 1440 -> 1024 -> 1440
 * must be expanded again).
 */
export function retainedOverride(
  override: ShellSidebarOverride | null,
  breakpoint: ShellBreakpoint,
): ShellSidebarOverride | null {
  return override !== null && override.at === breakpoint ? override : null;
}

/**
 * Browser-local key for the desktop rail choice. It holds only "collapsed" or
 * "expanded" - never a token, wallet address, account identifier or other
 * protected data.
 */
export const sidebarPreferenceKey = "debro:shell:sidebar";

/** The minimal storage surface the rail preference needs. */
export interface SidebarPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Parse a stored rail choice; anything else means "no preference". */
export function parseSidebarPreference(value: string | null): boolean | null {
  if (value === "collapsed") return true;
  if (value === "expanded") return false;
  return null;
}

/** The exact value written for a rail choice. */
export function formatSidebarPreference(collapsed: boolean): "collapsed" | "expanded" {
  return collapsed ? "collapsed" : "expanded";
}

/**
 * Read the stored rail choice. Missing storage, blocked storage (private
 * browsing, browser policy) and malformed values all resolve to "no
 * preference", so the shell keeps its responsive default.
 */
export function readSidebarPreference(storage: SidebarPreferenceStorage | null | undefined): boolean | null {
  if (!storage) return null;
  try {
    return parseSidebarPreference(storage.getItem(sidebarPreferenceKey));
  } catch {
    return null;
  }
}

/** Persist the rail choice; unavailable or full storage must never break the toggle. */
export function writeSidebarPreference(
  storage: SidebarPreferenceStorage | null | undefined,
  collapsed: boolean,
): void {
  if (!storage) return;
  try {
    storage.setItem(sidebarPreferenceKey, formatSidebarPreference(collapsed));
  } catch {
    /* Private browsing and quota errors leave the in-memory toggle working. */
  }
}

/**
 * A stored choice becomes the initial override only on the desktop/tablet
 * shell. The mobile shell has no rail, so a desktop preference can never
 * force its layout there.
 */
export function restoredOverride(
  stored: boolean | null,
  breakpoint: ShellBreakpoint,
): ShellSidebarOverride | null {
  if (stored === null || breakpoint === "mobile") return null;
  return { value: stored, at: breakpoint };
}
