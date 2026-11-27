import "server-only";

import { address } from "@debro-direct/solana-kit";
import { getTokenAccountsStatus } from "@debro-direct/sdk";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { AccountState, findAssociatedTokenPda, getTokenDecoder } from "@solana-program/token";
import { assertDevnetRpc } from "../read.mts";
import { FAUCET_TOKENS, FAUCET_TOKEN_PROGRAM } from "./amounts.mts";
import {
  decodeMintAccount, distributorHasInventory, hasEnoughSol,
  recipientNeedsAccounts, verifyMintFacts, type FaucetInventoryDTO,
} from "./inventory-rules.mts";
import type { FaucetRecipientTokenAccount } from "./payout-instructions.mts";

type InventoryRpc = ReturnType<typeof import("../read.mts").createDevnetRpc>;
const tokenDecoder = getTokenDecoder();

export interface VerifiedRecipientAccount extends FaucetRecipientTokenAccount {
  readonly derivedAddress: string;
  readonly programAddress: string | null;
}

export class InvalidRecipientAccountError extends Error {
  readonly reason: "invalid-token-program" | "recipient-account-invalid";

  constructor(reason: InvalidRecipientAccountError["reason"]) {
    super("Invalid faucet recipient token account");
    this.reason = reason;
  }
}

/** Read only canonical recipient ATAs, distinguishing unallocated PDAs from SPL accounts. */
export async function readFaucetRecipientAccounts(rpc: InventoryRpc, recipient: string): Promise<VerifiedRecipientAccount[]> {
  const owner = address(recipient);
  const tokenProgram = address(FAUCET_TOKEN_PROGRAM);
  return Promise.all(FAUCET_TOKENS.map(async (token) => {
    const mint = address(token.mint);
    const [derivedAddress] = await findAssociatedTokenPda({ mint, owner, tokenProgram });
    const { value } = await rpc.getAccountInfo(derivedAddress, { encoding: "base64" }).send();
    const unallocated = {
      mint, derivedAddress, address: null, exists: false, programAddress: null,
    };
    if (value === null) return unallocated;
    if (value.owner === SYSTEM_PROGRAM_ADDRESS) {
      // The ATA program tops up an already-funded, unallocated canonical PDA.
      // Any other System-owned state at that address is not a valid setup account.
      if (value.executable === false && value.space === BigInt(0) &&
          typeof value.lamports === "bigint" && value.lamports > BigInt(0) &&
          Array.isArray(value.data) && value.data.length === 2 &&
          value.data[0] === "" && value.data[1] === "base64") return unallocated;
      throw new InvalidRecipientAccountError("recipient-account-invalid");
    }
    if (value.owner !== tokenProgram) throw new InvalidRecipientAccountError("invalid-token-program");

    const [encoded, encoding] = Array.isArray(value.data) ? value.data : [];
    if (value.executable !== false || value.space !== BigInt(tokenDecoder.fixedSize) ||
        encoding !== "base64" || typeof encoded !== "string") {
      throw new InvalidRecipientAccountError("recipient-account-invalid");
    }
    const data = Buffer.from(encoded, "base64");
    if (data.length !== tokenDecoder.fixedSize || data.toString("base64") !== encoded) {
      throw new InvalidRecipientAccountError("recipient-account-invalid");
    }
    let tokenAccount;
    try {
      tokenAccount = tokenDecoder.decode(data);
    } catch {
      throw new InvalidRecipientAccountError("recipient-account-invalid");
    }
    if (tokenAccount.mint !== mint || tokenAccount.owner !== owner || tokenAccount.state !== AccountState.Initialized) {
      throw new InvalidRecipientAccountError("recipient-account-invalid");
    }
    return { mint, derivedAddress, address: derivedAddress, exists: true, programAddress: tokenProgram };
  }));
}

/** Read-only Devnet checks. This module never signs, sends, simulates or confirms. */
export async function readFaucetInventory(
  rpc: InventoryRpc,
  distributor: string,
  recipient: string,
): Promise<FaucetInventoryDTO> {
  const genesisHash = await assertDevnetRpc(rpc);
  const mints = FAUCET_TOKENS.map((token) => address(token.mint));
  const mintFacts = await Promise.all(mints.map(async (mint) => {
    const info = await rpc.getAccountInfo(mint, { encoding: "base64" }).send();
    return decodeMintAccount(info.value);
  }));
  const mintsVerified = mintFacts.every((facts) => facts !== null && verifyMintFacts(facts));

  const distributorStatuses = await getTokenAccountsStatus(rpc, address(distributor), mints);
  const recipientAccounts = await readFaucetRecipientAccounts(rpc, recipient);
  // Every present source account must match the exact mint and owner.
  for (const [index, status] of distributorStatuses.entries()) {
    if (status.mint !== mints[index] || status.owner !== address(distributor)) {
      throw new Error("Unexpected distributor token account");
    }
  }
  const lamports = (await rpc.getBalance(address(distributor)).send()).value;

  return {
    genesisHash,
    mintsVerified,
    inventorySufficient: distributorHasInventory(distributorStatuses),
    solSufficient: hasEnoughSol(lamports),
    missingRecipientAccounts: recipientNeedsAccounts(recipientAccounts),
    distributorBalanceLamports: String(lamports),
    // Carry the already-read public account state into payout preflight so the
    // same accounts are not fetched twice in one claim.
    observedSourceAccounts: distributorStatuses.map((status) => ({
      mint: String(status.mint), address: String(status.address), owner: String(status.owner),
      balance: status.balance, exists: status.exists,
    })),
    observedRecipientAccounts: recipientAccounts.map((account) => ({
      mint: String(account.mint), derivedAddress: account.derivedAddress, address: account.address,
      exists: account.exists, programAddress: account.programAddress,
    })),
  };
}
