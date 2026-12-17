import "server-only";
import type { DevelopmentJupiterAccess } from "../../transactions/development-jupiter";
import { createJupiterOptionalGet } from "../jupiter-optional-get.mts";
import { createJupiterMarketAdapters } from "./adapter.mts";

export function createJupiterMarketServer(development: DevelopmentJupiterAccess) {
  const get = createJupiterOptionalGet({ development, coordinator: development.coordinator });
  return createJupiterMarketAdapters({ get: (url, signal, parse) => get(url, {}, signal, parse) });
}
