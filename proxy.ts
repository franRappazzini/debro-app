import { NextRequest, NextResponse } from "next/server";
import { sanitizeDiscoverQuery } from "@/lib/auth/navigation.mts";

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  let destination: string | null = null;

  if (pathname === "/design-preview") {
    const callback = request.nextUrl.searchParams.get("privy_oauth_code") ||
      request.nextUrl.searchParams.get("privy_oauth_state") ||
      request.nextUrl.searchParams.get("privy_oauth_provider");
    destination = callback ? "/login" : "/";
  }
  else if (pathname === "/design-preview/discover") destination = "/discover";
  else if (pathname === "/design-preview/portfolio") destination = "/portfolio";
  else if (/^\/design-preview\/assets\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(pathname)) {
    destination = pathname.replace("/design-preview", "");
  }

  if (!destination) return NextResponse.next();

  const target = new URL(destination, request.url);
  if (destination === "/login") {
    for (const key of ["privy_oauth_code", "privy_oauth_state", "privy_oauth_provider", "next"]) {
      const value = request.nextUrl.searchParams.get(key);
      if (value !== null) target.searchParams.set(key, value);
    }
  }
  if (destination === "/discover") {
    const query = sanitizeDiscoverQuery(request.nextUrl.searchParams);
    if (query) target.search = `?${query}`;
  }

  return NextResponse.redirect(target, 307);
}

export const config = {
  matcher: ["/design-preview", "/design-preview/:path*"],
};
