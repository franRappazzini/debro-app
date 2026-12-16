import "server-only";
import type { createJupiterCoordinator } from "../../transactions/jupiter-request-coordinator.mts";
import { createJupiterOptionalGet } from "../jupiter-optional-get.mts";
import { createJupiterMarketAdapters } from "./adapter.mts";

/** Dormant until the Owner approves the server credential and shared bucket. */
export function createJupiterMarketServer({
  apiKey, coordinator,
}: {
  apiKey: string;
  coordinator: ReturnType<typeof createJupiterCoordinator>;
}) {
  if (!apiKey || apiKey.trim() !== apiKey || /\s/u.test(apiKey)) throw new Error("invalid-market-credential");
  const headers = { "x-api-key": apiKey };
  const get = createJupiterOptionalGet({ coordinator });
  return createJupiterMarketAdapters({ get: (url, signal, parse) => get(url, headers, signal, parse) });
}
