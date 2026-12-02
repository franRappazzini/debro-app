export async function register() {
  if (process.env.DEBRO_ENVIRONMENT === undefined && process.env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet") return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { readCanaryConfiguration } = await import("./lib/transactions/mainnet-canary.mts");
    readCanaryConfiguration(process.env);
  }
  // The application still uses its Devnet portfolio and standard Privy session.
  // A canary must never fall through to that application with mixed credentials.
  throw new Error("canary-application-inactive");
}
