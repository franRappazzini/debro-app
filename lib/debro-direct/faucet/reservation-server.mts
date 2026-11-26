import "server-only";

import { createDevnetRpc } from "../read.mts";
import { verifyFaucetRecipient } from "./access.mts";
import { getFaucetClaimStore } from "./durable-store.mts";
import { readFaucetInventory } from "./inventory.mts";
import { readFaucetConfig } from "./server-config.mts";
import {
  reserveFaucetClaim,
  type FaucetReservationResult,
} from "./service.mts";

/**
 * Internal server-only entry point with the real production dependencies.
 * It is deliberately not imported by any public route: connecting it to an
 * HTTP handler requires a separate, explicitly authorized activation change.
 */
export async function reserveFaucetClaimInternal(input: {
  readonly token: string | undefined;
  readonly wallet: unknown;
  readonly idempotencyKey: string | undefined;
  readonly now?: () => number;
}): Promise<FaucetReservationResult> {
  const config = readFaucetConfig();
  return reserveFaucetClaim({
    ...input,
    config,
    store: config.ok ? getFaucetClaimStore() : null,
    access: verifyFaucetRecipient,
    inventory: async (wallet) => {
      if (!config.ok) return { error: "unavailable" };
      try {
        return await readFaucetInventory(createDevnetRpc(), config.config.distributor, wallet);
      } catch {
        return { error: "rpc" };
      }
    },
  });
}
