import "server-only";

import { address } from "@debro-direct/solana-kit";
import {
  compileUnsignedTransaction,
  PRICE_TICK,
  prepareCreateOrder,
  prepareInitializeMakerState,
} from "@debro-direct/sdk";
import { assertDevnetRpc, createDevnetRpc } from "./read.mts";
import type { DirectOperation, DirectPreparedDTO } from "./types.mts";

/**
 * Prepare a DeBro Direct operation and compile it to unsigned v0 wire bytes.
 *
 * This module never accesses a private key, never signs and never broadcasts.
 * The returned base64 bytes must be handed to a user-authorized wallet.
 */
export async function prepareUnsignedOperation(
  operation: DirectOperation,
  walletAddress: string,
): Promise<DirectPreparedDTO> {
  const rpc = createDevnetRpc();
  await assertDevnetRpc(rpc);
  const maker = address(walletAddress);

  const prepared = operation === "onboard"
    ? await prepareInitializeMakerState({ rpc, maker })
    : await prepareCreateOrder({
      rpc,
      maker,
      side: "bid",
      price: PRICE_TICK,
      baseLots: BigInt(1),
    });

  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  const unsigned = compileUnsignedTransaction({
    prepared,
    feePayer: walletAddress,
    recentBlockhash: latestBlockhash.blockhash,
    lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
  });

  const details: Record<string, string> = {};
  for (const [key, value] of Object.entries(prepared.details)) {
    details[key] = String(value);
  }

  return {
    operation,
    feePayer: unsigned.feePayer,
    recentBlockhash: unsigned.recentBlockhash,
    lastValidBlockHeight: String(unsigned.lastValidBlockHeight),
    byteLength: unsigned.byteLength,
    unsignedBase64: Buffer.from(unsigned.bytes).toString("base64"),
    requiredSigners: unsigned.requiredSigners,
    details,
    warnings: prepared.warnings,
  };
}
