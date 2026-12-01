const callbackKeys = new Set([
  "privy_oauth_code",
  "privy_oauth_state",
  "privy_oauth_provider",
  "callback",
  "next",
]);

const assetPattern = /^\/assets\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u;

function safeDiscoverQuery(url: URL): string {
  const result = new URLSearchParams();
  for (const key of ["q", "category", "sort", "direction", "page"]) {
    const value = url.searchParams.get(key);
    if (value === null) continue;
    if (key === "q" && value.length <= 100) result.set(key, value);
    if (key === "category" && ["all", "stock", "etf"].includes(value)) result.set(key, value);
    if (key === "sort" && ["asset", "type", "market"].includes(value)) result.set(key, value);
    if (key === "direction" && ["ascending", "descending"].includes(value)) result.set(key, value);
    if (key === "page" && /^[1-9]\d{0,5}$/u.test(value)) result.set(key, value);
  }
  return result.toString();
}

/** Public recovery accepts only broker destinations, never external URLs. */
export function brokerDestination(value: unknown): string {
  if (typeof value !== "string" || /[\\\s%#]/u.test(value)) return "/";
  try {
    const url = new URL(value, "https://debro.invalid");
    if (url.origin !== "https://debro.invalid") return "/";
    if (Array.from(url.searchParams.keys()).some((key) => callbackKeys.has(key))) {
      return "/";
    }

    let pathname = url.pathname;
    if (pathname === "/design-preview") pathname = "/";
    else if (pathname === "/design-preview/discover") pathname = "/discover";
    else if (pathname === "/design-preview/portfolio") pathname = "/portfolio";
    else if (/^\/design-preview\/assets\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(pathname)) {
      pathname = pathname.replace("/design-preview", "");
    }

    if (pathname === "/" || pathname === "/discover" || pathname === "/portfolio" || assetPattern.test(pathname)) {
      if (pathname === "/discover") {
        const query = safeDiscoverQuery(url);
        return query ? `/discover?${query}` : "/discover";
      }
      return pathname;
    }
    return "/";
  } catch {
    return "/";
  }
}

export function loginDestination(destination: string) {
  return `/login?next=${encodeURIComponent(brokerDestination(destination))}`;
}
