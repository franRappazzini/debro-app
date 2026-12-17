import { attestDevelopmentMainnet } from "../lib/runtime/development-mainnet-attestation.mts";

export { attestDevelopmentMainnet, pinnedDevelopmentDatabase } from "../lib/runtime/development-mainnet-attestation.mts";

if (import.meta.main) {
  const result = await attestDevelopmentMainnet(process.env).catch(() => ({ status: "failed" }));
  console.log(JSON.stringify(result));
  if (result.status !== "verified") process.exitCode = 1;
}
