export { default as ApplicationShell } from "./ApplicationShell";
export type { ApplicationShellProps } from "./ApplicationShell";

export { default as AppHeader } from "./AppHeader";
export type { AppHeaderProps } from "./AppHeader";

export { default as EnvironmentBadge } from "./EnvironmentBadge";
export type { EnvironmentBadgeProps } from "./EnvironmentBadge";

export { default as AppSidebar } from "./AppSidebar";
export type { AppSidebarProps } from "./AppSidebar";

export { default as MobileNavigation } from "./MobileNavigation";
export type { MobileNavigationProps } from "./MobileNavigation";

export { default as NavigationItem } from "./NavigationItem";
export type { NavigationItemProps } from "./NavigationItem";

export {
  shellNavigation,
  localizeNavigation,
  activeNavigation,
  breakpointForWidth,
  defaultCollapsed,
  sidebarAttribute,
  retainedOverride,
} from "./navigation.mts";
export type {
  ShellNavigationItem,
  ShellNavigationEntry,
  ShellNavigationId,
  ShellBreakpoint,
  ShellIconName,
  ShellSidebarOverride,
} from "./navigation.mts";
