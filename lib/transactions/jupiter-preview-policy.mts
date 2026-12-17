import { createPublicKey, verify } from "node:crypto";

const platformFetch = globalThis.fetch;
type Environment = Readonly<Record<string, string | undefined>>;
export type DevelopmentJupiterUse = "market" | "trading";

export function developmentJupiterContext(env: Environment, use: DevelopmentJupiterUse) {
  const flag = use === "market" ? env.DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED : env.DEBRO_DEVELOPMENT_TRADING_ENABLED;
  const reads = env.DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED;
  const { VERCEL_PROJECT_ID: projectId, VERCEL_DEPLOYMENT_ID: deploymentId, VERCEL_GIT_COMMIT_SHA: revision,
    DEBRO_DEV_EXPECTED_POOLED_HOST: pooledHost, DEBRO_DEVELOPMENT_JUPITER_OWNER_PUBLIC_KEY: publicKey } = env;
  if (flag !== "true" || (use === "trading" ? reads !== "true" : ![undefined, "true", "false"].includes(reads)) ||
      env.VERCEL !== "1" || env.VERCEL_ENV !== "preview" || env.VERCEL_TARGET_ENV !== "preview" ||
      env.VERCEL_GIT_COMMIT_REF !== "development" || env.VERCEL_GIT_PROVIDER !== "github" ||
      env.VERCEL_GIT_REPO_OWNER?.toLowerCase() !== "franrappazzini" || env.VERCEL_GIT_REPO_SLUG !== "debro-app" ||
      !projectId || !/^prj_[A-Za-z0-9]+$/u.test(projectId) || !deploymentId || !/^dpl_[A-Za-z0-9]+$/u.test(deploymentId) ||
      !revision || !/^[a-f0-9]{40}$/u.test(revision) || !pooledHost || env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
      env.DEBRO_ENVIRONMENT !== undefined || env.NEXT_PUBLIC_DEBRO_CANARY === "true" ||
      env.DEBRO_MAINNET_TRADING_ENABLED === "true" || Object.keys(env).some(key => key.startsWith("DEBRO_CANARY_") && !!env[key]) ||
      !publicKey || !/^[A-Za-z0-9_-]{59}$/u.test(publicKey)) return null;
  return { projectId, deploymentId, revision, pooledHost, publicKey };
}

export function verifyDevelopmentJupiterApproval(context: NonNullable<ReturnType<typeof developmentJupiterContext>>,
  envelope: unknown, keyFingerprint: string, now = Date.now()) {
  if (!envelope || typeof envelope !== "object" || !("payload" in envelope) || !("signature" in envelope) ||
      typeof envelope.payload !== "string" || !/^[A-Za-z0-9_-]{1,1400}$/u.test(envelope.payload) ||
      typeof envelope.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/u.test(envelope.signature)) return null;
  try {
    const payload = Buffer.from(envelope.payload, "base64url");
    const signature = Buffer.from(envelope.signature, "base64url");
    const key = createPublicKey({ key: Buffer.from(context.publicKey, "base64url"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ed25519" || !verify(null, payload, key, signature)) return null;
    const grant = JSON.parse(payload.toString("utf8"));
    if (grant?.purpose !== "debro-development-jupiter-allocation/v1" ||
        grant.projectId !== context.projectId || grant.deploymentId !== context.deploymentId ||
        grant.revision !== context.revision || grant.pooledHost !== context.pooledHost ||
        grant.keyFingerprint !== keyFingerprint || grant.evidence !== "attested-retirement-and-drain" ||
        !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt) ||
        grant.issuedAt > now || grant.expiresAt <= now || grant.expiresAt > grant.issuedAt + 86_400_000) return null;
    return { expiresAt: grant.expiresAt as number, market: grant.market === true,
      trading: grant.trading === true, referenceCosts: grant.market === true && grant.referenceCosts === true };
  } catch {
    return null;
  }
}

/** Callers can inject fixture I/O. Explicitly passing platform fetch uses the same live gate as the default. */
export function usesJupiterFixtureFetch(fetcher: typeof fetch | undefined) {
  return fetcher !== undefined && fetcher !== platformFetch && fetcher !== globalThis.fetch;
}

export function jupiterReadAllowed(env: Environment, fixture = false) {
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
