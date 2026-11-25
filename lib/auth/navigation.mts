/** Public recovery accepts only broker destinations, never external URLs. */
export function brokerDestination(value: unknown): string {
  if (typeof value !== "string" || /[\\\s%#]/u.test(value)) return "/design-preview";
  try {
    const url = new URL(value, "https://debro.invalid");
    if (url.origin !== "https://debro.invalid" ||
        !/^\/design-preview(?:\/(?:discover|portfolio|assets\/[a-z0-9][a-z0-9._-]{0,63}))?$/u.test(url.pathname)) {
      return "/design-preview";
    }
    // Preserve only the broker's pathname; tokens/callback values never travel here.
    return url.pathname;
  } catch {
    return "/design-preview";
  }
}

export function loginDestination(destination: string) {
  return `/login?next=${encodeURIComponent(brokerDestination(destination))}`;
}
