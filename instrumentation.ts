export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.DEBRO_ENVIRONMENT === undefined && process.env.VERCEL_GIT_COMMIT_REF !== "gecko-mainnet" &&
      process.env.NEXT_PUBLIC_DEBRO_CANARY !== "true") return;
  const { getCanaryRuntime } = await import("./lib/transactions/canary-runtime");
  await getCanaryRuntime();
}
