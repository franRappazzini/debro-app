import "server-only";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createIdentityVerifier } from "./identity.mts";
import { readCanaryConfiguration } from "../transactions/mainnet-canary.mts";
import { loginDestination } from "./navigation.mts";
import { readDevelopmentMainnetConfiguration } from "../portfolio/development-mainnet.mts";

let verify: ReturnType<typeof createIdentityVerifier> | undefined;

export function authenticationConfigured() {
  return Boolean(authenticationOptions());
}

function authenticationOptions() {
  const development = readDevelopmentMainnetConfiguration(process.env);
  if (development.status === "invalid") return null;
  if (development.status === "ready") return { appId: development.appId, appSecret: development.appSecret };
  const canary = readCanaryConfiguration(process.env);
  if (canary) return { appId: canary.appId, appSecret: canary.appSecret };
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  const appSecret = process.env.PRIVY_APP_SECRET;
  return appId && appSecret ? { appId, appSecret } : null;
}

export async function verifyIdentity(token: string | undefined) {
  if (!token) return null;
  // The official SDK also reads the clock on cached JWKS hits. Cookie access
  // alone does not exclude this warm-cache path from partial prerendering.
  await connection();
  const config = authenticationOptions();
  if (!config) return null;
  verify ??= createIdentityVerifier({ appId: config.appId, appSecret: config.appSecret });
  const identity = await verify(token);
  return identity?.sessionId && identity.expiresAt * 1000 > Date.now() ? identity : null;
}

// Request-time only. Do not cache sessions, identities or tokens across requests.
export async function requestIdentity() {
  const store = await cookies();
  return verifyIdentity(store.get("privy-token")?.value);
}

export async function requireIdentity(destination: string) {
  const identity = await requestIdentity();
  if (!identity) redirect(loginDestination(destination));
  return identity;
}
