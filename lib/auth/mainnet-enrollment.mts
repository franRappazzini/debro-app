/** Server-side enrollment primitive. This does not activate the new access model. */
type Environment = Readonly<Record<string, string | undefined>>;
const did = /^did:privy:[A-Za-z0-9_-]{1,256}$/u;

export function parseTesterIds(raw: string | undefined): ReadonlySet<string> | null {
  if (!raw || raw.length > 32_768) return null;
  try {
    const values: unknown = JSON.parse(raw);
    if (!Array.isArray(values) || values.length === 0 ||
        values.some(value => typeof value !== "string" || !did.test(value))) return null;
    const ids = new Set<string>(values);
    return ids.size === values.length ? ids : null;
  } catch {
    return null;
  }
}

/** Apply only to verified SDK claims, never a client-supplied ID. */
export function permitsVerifiedIdentity(env: Environment, userId: string): boolean {
  const canary = env.DEBRO_ENVIRONMENT === "gecko-mainnet" ||
    env.VERCEL_GIT_COMMIT_REF === "gecko-mainnet" ||
    env.NEXT_PUBLIC_DEBRO_CANARY === "true";
  // The old independently protected environment remains unchanged until cutover.
  if (env.DEBRO_MAINNET_ACCESS_MODE === undefined) return env.DEBRO_MAINNET_TESTER_IDS === undefined;
  if (!canary || env.DEBRO_MAINNET_ACCESS_MODE !== "privy-enrolled" ||
      env.DEBRO_ENVIRONMENT !== "gecko-mainnet" || env.VERCEL_ENV !== "preview" ||
      env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet" ||
      env.NEXT_PUBLIC_DEBRO_CANARY !== "true" || env.DEBRO_CANARY_NETWORK !== "mainnet") return false;
  return parseTesterIds(env.DEBRO_MAINNET_TESTER_IDS)?.has(userId) === true;
}
