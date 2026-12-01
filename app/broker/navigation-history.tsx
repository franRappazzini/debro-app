"use client";
import { createContext, useContext, useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
const PreviousRoute = createContext<() => string | null>(() => null);
export function PreviewHistory({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const routes = useRef<{ current: string; previous: string | null }>({ current: pathname, previous: null });
  useEffect(() => {
    if (pathname !== routes.current.current) routes.current = { current: pathname, previous: routes.current.current };
  }, [pathname]);
  return <PreviousRoute.Provider value={() => routes.current.previous}>{children}</PreviousRoute.Provider>;
}
export function usePreviousPreviewRoute() { return useContext(PreviousRoute); }
