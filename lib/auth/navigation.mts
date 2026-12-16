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
  for (const key of ["q", "category", "sort", "direction", "metrics", "page"]) {
    const value = searchParams.get(key);
    if (value === null) continue;
    if (key === "q" && value.length <= 100 && !/[\u0000-\u001f\u007f]/u.test(value)) result.set(key, value);
    if (key === "category" && ["all", "stock", "etf"].includes(value)) result.set(key, value);
    if (key === "metrics" && value.length <= 80 && /^[a-z0-9,]*$/u.test(value)) result.set(key, value);
    if (key === "sort" && ["asset", "type", "market", "price", "change", "change7d", "change30d", "change1y", "volume", "cap", "liquidity"].includes(value)) result.set(key, value);
    if (key === "direction" && ["ascending", "descending"].includes(value)) result.set(key, value);
    if (key === "page" && /^[1-9]\d{0,5}$/u.test(value)) result.set(key, value);
  }
  return result.toString();
}

function unsafeRecoveryPath(value: string): boolean {
  const rawPath = value.split(/[?#]/u, 1)[0];
  if (/[\\\u0000-\u001f\u007f]/u.test(rawPath) || rawPath.includes("//")) return true;
  if (/(?:^|\/)\.{1,2}(?:\/|$)/u.test(rawPath)) return true;

  let decoded = rawPath;
  for (let pass = 0; pass < 3; pass++) {
    if (/%(?![0-9a-fA-F]{2})/u.test(decoded)) return true;
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return true;
    }
    if (/[\\\u0000-\u001f\u007f]/u.test(decoded) || decoded.includes("//")) return true;
    if (/(?:^|\/)\.{1,2}(?:\/|$)/u.test(decoded)) return true;
  }
  return false;
}

/** Public recovery accepts only broker destinations, never external URLs. */
export function brokerDestination(value: unknown): string {
  if (typeof value !== "string" || /[\\#\u0000-\u001f\u007f]/u.test(value) || !value.startsWith("/")) return "/";
  if (unsafeRecoveryPath(value)) return "/";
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
