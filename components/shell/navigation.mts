export type ShellIconName =
  | "home"
  | "discover"
  | "portfolio"
  | "watchlist"
  | "search"
  | "account"
  | "chevron-left"
  | "chevron-right";

export type ShellNavigationId = "home" | "discover" | "portfolio" | "watchlist";

type ShellMessageKey =
  | "broker.nav.home"
  | "broker.nav.discover"
  | "broker.nav.portfolio"
  | "broker.nav.watchlist";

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
}

export const shellNavigation: readonly ShellNavigationItem[] = [
  { id: "home", href: "/design-preview", label: "broker.nav.home", icon: "home" },
  { id: "discover", href: "/design-preview/discover", label: "broker.nav.discover", icon: "discover" },
  { id: "portfolio", href: "/design-preview/portfolio", label: "broker.nav.portfolio", icon: "portfolio" },
  { id: "watchlist", href: null, label: "broker.nav.watchlist", icon: "watchlist" },
];

/** Localized entry ready for rendering; produced once by the shell. */
export interface ShellNavigationEntry {
  readonly id: ShellNavigationId;
  readonly href: string | null;
  readonly label: string;
  readonly icon: ShellIconName;
}

export function localizeNavigation(t: (key: ShellMessageKey) => string): readonly ShellNavigationEntry[] {
  return shellNavigation.map((item) => ({
    id: item.id,
    href: item.href,
    label: t(item.label),
    icon: item.icon,
  }));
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
