import { createHash } from "node:crypto";
import type { PrivyClientOptions } from "@privy-io/node";

type Environment = Readonly<Record<string, string | undefined>>;

export function readDevelopmentPrivyConfiguration(env: Environment) {
  const flag = env.DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED;
  const market = env.DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED;
  const trading = env.DEBRO_DEVELOPMENT_TRADING_ENABLED;
  const off = { status: "off" } as const;
  const invalid = { status: "invalid" } as const;
  if ([flag, market, trading].some(value => value !== undefined && value !== "false" && value !== "true") ||
      (trading === "true" && flag !== "true")) return invalid;
  if (flag !== "true" && market !== "true") return off;
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0" || env.VERCEL !== "1" || env.VERCEL_ENV !== "preview" ||
      (env.VERCEL_TARGET_ENV !== undefined && env.VERCEL_TARGET_ENV !== "preview") ||
      env.VERCEL_GIT_PROVIDER !== "github" || env.VERCEL_GIT_COMMIT_REF !== "development" ||
      env.VERCEL_GIT_REPO_OWNER?.toLowerCase() !== "franrappazzini" ||
      env.VERCEL_GIT_REPO_SLUG !== "debro-app" || env.NEXT_PUBLIC_DEBRO_CANARY === "true" ||
      env.DEBRO_ENVIRONMENT !== undefined || env.DEBRO_CANARY_NETWORK !== undefined ||
      (env.DEBRO_MAINNET_TRADING_ENABLED !== undefined && env.DEBRO_MAINNET_TRADING_ENABLED !== "false")) return invalid;

  const appId = env.DEBRO_DEVELOPMENT_PRIVY_APP_ID;
  const clientId = env.DEBRO_DEVELOPMENT_PRIVY_CLIENT_ID;
  const appSecret = env.DEBRO_DEVELOPMENT_PRIVY_APP_SECRET;
  const value = (input: string | undefined): input is string => Boolean(input && input === input.trim());
  if (!value(appId) || !value(clientId) || !value(appSecret) ||
      appId !== env.NEXT_PUBLIC_PRIVY_APP_ID || clientId !== env.NEXT_PUBLIC_PRIVY_CLIENT_ID ||
      appId === env.DEBRO_CANARY_PRIVY_APP_ID || appSecret === env.DEBRO_CANARY_PRIVY_APP_SECRET) return invalid;

  return { status: "ready", appId, clientId, appSecret } as const;
}

export function readDevelopmentMainnetConfiguration(env: Environment) {
  const identity = readDevelopmentPrivyConfiguration(env);
  if (identity.status === "invalid") return identity;
  if (env.DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED !== "true") return { status: "off" } as const;
  const invalid = { status: "invalid" } as const;
  if (identity.status !== "ready") return invalid;

  const rpcUrl = env.DEBRO_DEVELOPMENT_RPC_URL;
  if (!rpcUrl || rpcUrl !== rpcUrl.trim()) return invalid;
  try {
    const url = new URL(rpcUrl);
    if (url.protocol !== "https:" || url.origin !== env.DEBRO_DEVELOPMENT_RPC_ORIGIN ||
        url.username || url.password || url.hash || /(^|\.)solana\.com\.?$/iu.test(url.hostname) ||
        url.href === env.DEBRO_CANARY_RPC_URL ||
        createHash("sha256").update(url.href).digest("hex") !== env.DEBRO_DEVELOPMENT_RPC_URL_SHA256) return invalid;
    return { ...identity, environment: "development", network: "mainnet", rpcUrl: url.href } as const;
  } catch {
    return invalid;
  }
}

export function developmentPrivyOptions({ appId, appSecret }: Pick<PrivyClientOptions, "appId" | "appSecret">): PrivyClientOptions {
  return { appId, appSecret, apiUrl: "https://api.privy.io", logLevel: "off", fetchOptions: { redirect: "error" } };
}
