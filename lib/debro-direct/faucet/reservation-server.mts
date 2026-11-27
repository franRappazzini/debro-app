import "server-only";

import { createDevnetRpc } from "../read.mts";
import { verifyFaucetRecipient } from "./access.mts";
import { checkFaucetDatabaseHealth } from "./database-health.mts";
import { getFaucetClaimStore } from "./durable-store.mts";
import { readFaucetInventory } from "./inventory.mts";
import {
  prepareFaucetPayoutAttempt, reconcileFaucetPayoutAttemptDetailed, submitFaucetPayoutAttemptDetailed,
} from "./payout-transaction.mts";
import { getFaucetPayoutSigner, readFaucetConfig } from "./server-config.mts";
import { handleFaucetClaim, type ClaimInput, type ClaimResult } from "./service.mts";

export async function executeFaucetRequest(
  input: Pick<ClaimInput, "mode" | "token" | "wallet" | "idempotencyKey">,
): Promise<ClaimResult> {
  const signer = getFaucetPayoutSigner();
  const config = readFaucetConfig(signer);
  if (!config.ok) return { ok: false, code: config.reason };
  if (!signer) return { ok: false, code: "distribution-not-activated" };
  if (!input.token) return { ok: false, code: "unauthenticated" };
  const access = await verifyFaucetRecipient(input.token, input.wallet).catch(() => null);
  if (!access?.ok) return { ok: false, code: access?.reason ?? "unauthenticated" };
  if (access.wallet === config.config.distributor) return { ok: false, code: "invalid-wallet" };
  if (await checkFaucetDatabaseHealth(true) !== "ready") {
    return { ok: false, code: "claim-store-unavailable" };
  }
  try {
    const rpc = createDevnetRpc();
    const store = getFaucetClaimStore();
    return await handleFaucetClaim({
      ...input,
      config,
      store,
      access: async () => access,
      inventory: async (wallet) => {
        try {
          return await readFaucetInventory(rpc, config.config.distributor, wallet);
        } catch {
          return { error: "rpc" };
        }
      },
      execution: {
        async prepare(recipient) {
          const result = await prepareFaucetPayoutAttempt({ rpc, recipient, signer });
          if (result.status !== "prepared") return null;
          const { attempt } = result;
          return {
            identity: {
              signature: attempt.signature,
              messageHash: attempt.messageHash,
              blockhash: attempt.blockhash,
              lastValidBlockHeight: attempt.lastValidBlockHeight,
            },
            submit: (journaled) => submitFaucetPayoutAttemptDetailed(attempt, journaled),
          };
        },
        reconcile: (recipient, attempt) => reconcileFaucetPayoutAttemptDetailed({ rpc, recipient, attempt }),
      },
    });
  } catch {
    return { ok: false, code: "rpc-failure" };
  }
}
