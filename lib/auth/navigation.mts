/** Public recovery accepts only broker destinations, never external URLs. */
export function brokerDestination(value: unknown): string {
  if (typeof value !== "string") return "/";
  const pathname = value.split("?", 1)[0];
  return /^\/(?:discover|portfolio|demo-tokens|assets\/[a-z0-9][a-z0-9._-]{0,63})?$/u.test(pathname)
    && !/[\\\s%#]/u.test(value) ? pathname : "/";
}

export function loginDestination(destination: string) {
  return `/login?next=${encodeURIComponent(brokerDestination(destination))}`;
}
