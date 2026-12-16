/** Development has no approved Jupiter allocation. A hosted Preview requires known canary provenance. */
export function jupiterReadAllowed(env: Readonly<Record<string, string | undefined>>) {
  if (env.VERCEL_GIT_COMMIT_REF === "development") return false;
  const hosted = env.VERCEL === "1" || env.VERCEL_URL !== undefined;
  const preview = env.VERCEL_ENV === "preview" || env.VERCEL_TARGET_ENV === "preview";
  if (!preview && (!hosted || env.VERCEL_ENV === "production")) return true;
  if (env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet" ||
      (env.VERCEL_TARGET_ENV !== undefined && env.VERCEL_TARGET_ENV !== "preview") ||
      env.DEBRO_ENVIRONMENT !== "gecko-mainnet" || env.DEBRO_CANARY_NETWORK !== "mainnet" ||
      env.NEXT_PUBLIC_DEBRO_CANARY !== "true") return false;
  // The standalone browser fixtures declare a synthetic canary without
  // Vercel system metadata. Hosted traffic requires first-party Git provenance.
  return !hosted || (env.VERCEL_GIT_PROVIDER === "github" &&
    env.VERCEL_GIT_REPO_OWNER?.toLowerCase() === "franrappazzini" && env.VERCEL_GIT_REPO_SLUG === "debro-app");
}
