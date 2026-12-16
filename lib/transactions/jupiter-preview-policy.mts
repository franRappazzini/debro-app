const platformFetch = globalThis.fetch;

/** Callers can inject fixture I/O. Explicitly passing platform fetch uses the same live gate as the default. */
export function usesJupiterFixtureFetch(fetcher: typeof fetch | undefined) {
  return fetcher !== undefined && fetcher !== platformFetch && fetcher !== globalThis.fetch;
}

export function jupiterReadAllowed(env: Readonly<Record<string, string | undefined>>, fixture = false) {
  if (env.VERCEL_GIT_COMMIT_REF === "development") return false;
  const { VERCEL: vercel, VERCEL_ENV: environment, VERCEL_TARGET_ENV: target,
    VERCEL_GIT_COMMIT_REF: ref, VERCEL_GIT_PROVIDER: provider, VERCEL_GIT_REPO_OWNER: owner,
    VERCEL_GIT_REPO_SLUG: repo } = env;
  if ([vercel, environment, target, ref, provider, owner, repo, env.VERCEL_URL].every(value => value === undefined)) {
    return fixture;
  }
  if (vercel !== "1" || provider !== "github" || owner?.toLowerCase() !== "franrappazzini" || repo !== "debro-app") return false;
  if (environment === "production" && ref === "main" && (target === undefined || target === "production")) return true;
  return environment === "preview" && ref === "gecko-mainnet" && (target === undefined || target === "preview") &&
    env.DEBRO_ENVIRONMENT === "gecko-mainnet" && env.DEBRO_CANARY_NETWORK === "mainnet" &&
    env.NEXT_PUBLIC_DEBRO_CANARY === "true";
}
