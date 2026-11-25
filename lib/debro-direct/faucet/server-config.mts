import "server-only";

import { evaluateFaucetEnv, type FaucetConfigResult } from "./gates.mts";

/** Server-only entry point: environment access stays behind `server-only`. */
export function readFaucetConfig(): FaucetConfigResult {
  return evaluateFaucetEnv(process.env);
}
