/** Require an explicit server flag even on a properly configured Devnet deployment. */
export function explicitDevnetTradingActivation(env: Record<string, string | undefined>): boolean {
  return env.DEBRO_DIRECT_TRADING_ACTIVATION === "dev3-devnet" &&
    env.VERCEL_ENV === "preview" && env.VERCEL_GIT_COMMIT_REF === "dev3" &&
    Boolean(env.DEBRO_DIRECT_TRADING_DATABASE_URL);
}
