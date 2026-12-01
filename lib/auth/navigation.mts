const callbackKeys = new Set([
  "privy_oauth_code",
  "privy_oauth_state",
  "privy_oauth_provider",
  "callback",
  "next",
]);

const assetPattern = /^\/assets\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u;

export function sanitizeDiscoverQuery(searchParams: URLSearchParams): string {
  const result = new URLSearchParams();
  for (const key of ["q", "category", "sort", "direction", "page"]) {
    const value = searchParams.get(key);
    if (value === null) continue;
    if (key === "q" && value.length <= 100 && !/[\u0000-\u001f\u007f]/u.test(value)) result.set(key, value);
    if (key === "category" && ["all", "stock", "etf"].includes(value)) result.set(key, value);
    if (key === "sort" && ["asset", "type", "market"].includes(value)) result.set(key, value);
    if (key === "direction" && ["ascending", "descending"].includes(value)) result.set(key, value);
    if (key === "page" && /^[1-9]\d{0,5}$/u.test(value)) result.set(key, value);
  }
  return result.toString();
}

/** Public recovery accepts only broker destinations, never external URLs. */
export function brokerDestination(value: unknown): string {
  if (typeof value !== "string" || /[\\#\u0000-\u001f\u007f]/u.test(value) || !value.startsWith("/")) return "/";
  const queryIndex = value.indexOf("?");
  const fragment = queryIndex >= 0 ? value.slice(queryIndex + 1) : "";
  if (/%(?![0-9a-fA-F]{2})/u.test(fragment)) return "/";
  try {
    const url = new URL(value, "https://debro.invalid");
    if (url.origin !== "https://debro.invalid") return "/";
    if (url.username || url.password || url.pathname.includes("%") || url.pathname.includes("\\") || url.pathname.includes("//")) return "/";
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
        const query = sanitizeDiscoverQuery(url.searchParams);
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
