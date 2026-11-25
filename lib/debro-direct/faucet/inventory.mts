import "server-only";

import { address } from "@debro-direct/solana-kit";
import {
  DEVNET_CONFIG,
  getTokenAccountsStatus,
} from "@debro-direct/sdk";
import { assertDevnetRpc } from "../read.mts";
import { base58Encode } from "../address.mts";
import { FAUCET_TOKENS } from "./amounts.mts";
import {
  distributorHasInventory, hasEnoughSol, recipientNeedsAccounts, verifyMintFacts,
  type FaucetInventoryDTO, type MintFacts,
} from "./inventory-rules.mts";

function decodeMint(value: unknown): MintFacts | null {
  if (!value || typeof value !== "object") return null;
  const account = value as { owner?: unknown; data?: unknown };
  if (typeof account.owner !== "string" || !Array.isArray(account.data)) return null;
  const encoded = account.data[0];
  if (typeof encoded !== "string") return null;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length !== 82) return null;
  return {
    owner: account.owner,
    authority: base58Encode(bytes.subarray(0, 32)),
    decimals: bytes[44] ?? -1,
    initialized: bytes[45] === 1,
  };
}

/** Read-only Devnet checks. This module never signs, sends, simulates or confirms. */
export async function readFaucetInventory(
  rpc: ReturnType<typeof import("../read.mts").createDevnetRpc>,
  distributor: string,
  recipient: string,
): Promise<FaucetInventoryDTO> {
  const genesisHash = await assertDevnetRpc(rpc);
  const mints = FAUCET_TOKENS.map((token) => address(token.mint));
  const mintFacts = await Promise.all(mints.map(async (mint) => {
    const info = await rpc.getAccountInfo(mint, { encoding: "base64" }).send();
    return decodeMint(info.value);
  }));
  const mintsVerified = mintFacts.every((facts) => facts !== null && verifyMintFacts(facts));

  const distributorStatuses = await getTokenAccountsStatus(rpc, address(distributor), mints);
  const recipientStatuses = await getTokenAccountsStatus(rpc, address(recipient), mints);
  // Even a missing ATA yields its derived address; every present account must
  // match the exact mint and owner before it can count as inventory.
  for (const [index, status] of distributorStatuses.entries()) {
    if (status.mint !== mints[index] || status.owner !== address(distributor)) {
      throw new Error("Unexpected distributor token account");
    }
  }
  for (const [index, status] of recipientStatuses.entries()) {
    if (status.mint !== mints[index] || status.owner !== address(recipient)) {
      throw new Error("Unexpected recipient token account");
    }
  }
  const lamports = (await rpc.getBalance(address(distributor)).send()).value;

  return {
    genesisHash,
    mintsVerified,
    inventorySufficient: distributorHasInventory(distributorStatuses),
    solSufficient: hasEnoughSol(lamports),
    missingRecipientAccounts: recipientNeedsAccounts(recipientStatuses),
    distributorBalanceLamports: String(lamports),
  };
}

export const FAUCET_MINT_ADDRESS = DEVNET_CONFIG.baseMint;
