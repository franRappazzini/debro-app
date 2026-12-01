"use client";

import { usePathname } from "next/navigation";
import { activeNavigation } from "@/components/shell/navigation.mts";

/** Shared active-route derivation for shell-level page decoration. */
export function useActiveNavigation() {
  return activeNavigation(usePathname());
}
