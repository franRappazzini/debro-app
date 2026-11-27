/**
 * Offline SPL Token instruction builder for the fixed demo-token faucet payout.
 *
 * Pure and side-effect free: no environment access, key material, signer,
 * blockhash, RPC, simulation, send, mint, airdrop or database write. The caller
 * supplies previously validated account state; every value is revalidated here
 * before an instruction is produced. The result is an instruction collection
 * plus public metadata only. A separate, explicitly authorized future change
 * would have to sign and submit it — nothing here can do either.
 */

import { getTransferSolInstruction, SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstructionDataEncoder,
  getTransferCheckedInstruction,
} from "@solana-program/token";
import {
  AccountRole,
  address,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { isValidSolanaAddress } from "../address.mts";
import { DIRECT_DEVNET_GENESIS_HASH } from "../config.mts";
import {
  atomsToDisplay,
  FAUCET_DECIMALS,
  FAUCET_SOL_LAMPORTS,
  FAUCET_TOKENS,
  FAUCET_TOKEN_PROGRAM,
  isAllowedDistributor,
  type FaucetSymbol,
} from "./amounts.mts";

export type FaucetPayoutErrorCode =
  | "invalid-address"
  | "invalid-distributor"
  | "distributor-equals-recipient"
  | "invalid-mint"
  | "invalid-token-program"
  | "invalid-source-account"
  | "insufficient-balance"
  | "invalid-recipient-ata";

export class FaucetPayoutError extends Error {
  readonly code: FaucetPayoutErrorCode;

  constructor(code: FaucetPayoutErrorCode) {
    super(`Faucet payout cannot be prepared: ${code}`);
    this.name = "FaucetPayoutError";
    this.code = code;
  }
}

function fail(code: FaucetPayoutErrorCode): never {
  throw new FaucetPayoutError(code);
}

function requireAddress(value: unknown, code: FaucetPayoutErrorCode): Address {
  if (!isValidSolanaAddress(value)) fail(code);
  return address(value);
}

export interface FaucetSourceTokenAccount {
  readonly mint: string;
  readonly address: string;
  readonly owner: string;
  readonly balance: bigint;
  readonly exists: boolean;
}

export interface FaucetRecipientTokenAccount {
  readonly mint: string;
  readonly address: string | null;
  readonly exists: boolean;
}

export interface FaucetPayoutInput {
  readonly distributor: string;
  readonly recipient: string;
  readonly tokenProgram: string;
  readonly sourceAccounts: readonly FaucetSourceTokenAccount[];
  readonly recipientAccounts: readonly FaucetRecipientTokenAccount[];
}

export interface FaucetPayoutTransferMetadata {
  readonly symbol: FaucetSymbol;
  readonly mint: string;
  readonly source: string;
  readonly destination: string;
  readonly atoms: string;
  readonly amount: string;
  readonly decimals: number;
}

/** Public metadata for the single fixed native System Program transfer. */
export interface FaucetPayoutSolTransferMetadata {
  readonly source: string;
  readonly destination: string;
  readonly lamports: string;
}

export interface FaucetPayoutInstructions {
  readonly instructions: readonly Instruction[];
  readonly feePayer: string;
  readonly authority: string;
  readonly recipient: string;
  readonly tokenProgram: string;
  readonly genesisHash: string;
  readonly transfers: readonly FaucetPayoutTransferMetadata[];
  readonly solTransfer: FaucetPayoutSolTransferMetadata;
}

/**
 * Idempotent ATA creation is assembled from the package's exported data codec
 * and Kit account roles. The generated helper for this instruction requires a
 * `TransactionSigner`; offline preparation must not hold one. The payer is
 * marked as the required writable signer account by role only — no signer
 * object or key is embedded, and nothing is signed here.
 */
function createAssociatedTokenInstruction(
  payer: Address,
  ata: Address,
  owner: Address,
  mint: Address,
  tokenProgram: Address,
): Instruction {
  return Object.freeze({
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: payer, role: AccountRole.WRITABLE_SIGNER },
      { address: ata, role: AccountRole.WRITABLE },
      { address: owner, role: AccountRole.READONLY },
      { address: mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: tokenProgram, role: AccountRole.READONLY },
    ],
    data: getCreateAssociatedTokenIdempotentInstructionDataEncoder().encode({}),
  } satisfies Instruction);
}

/**
 * `getTransferSolInstruction` types its source as a TransactionSigner, but the
 * generator only reads the address. Offline preparation must not hold a signer,
 * so pass an address-only stand-in and keep only the generated program, data and
 * account addresses. The source role is restored to writable-signer by the
 * distributor's existing fee-payer signature; no signer object or key is kept.
 */
function createTransferSolInstruction(source: Address, destination: Address): Instruction {
  const generated = getTransferSolInstruction({
    source: { address: source } as unknown as TransactionSigner,
    destination,
    amount: FAUCET_SOL_LAMPORTS,
  });
  return Object.freeze({
    ...generated,
    accounts: generated.accounts.map((account, index) => Object.freeze({
      address: account.address,
      role: index === 0 ? AccountRole.WRITABLE_SIGNER : account.role,
    })),
  } satisfies Instruction);
}

function validateUniqueMints(
  entries: readonly { readonly mint: string }[],
  code: FaucetPayoutErrorCode,
): void {
  if (entries.length !== FAUCET_TOKENS.length) fail(code);
  const expected = new Set<string>(FAUCET_TOKENS.map((token) => token.mint));
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!expected.has(entry.mint) || seen.has(entry.mint)) fail(code);
    seen.add(entry.mint);
  }
}

/**
 * Prepare (never execute) the payout instructions. Account setup comes first,
 * followed by dSTOCK and dUSDC transferChecked instructions and finally exactly
 * one native System Program transfer of FAUCET_SOL_LAMPORTS to the recipient.
 * Amounts and destinations are the repository's fixed values; callers cannot
 * supply amounts or destination accounts.
 */
export async function buildFaucetPayoutInstructions(
  input: FaucetPayoutInput,
): Promise<FaucetPayoutInstructions> {
  const distributor = requireAddress(input.distributor, "invalid-address");
  const recipient = requireAddress(input.recipient, "invalid-address");
  if (!isAllowedDistributor(input.distributor)) fail("invalid-distributor");
  if (input.distributor === input.recipient) fail("distributor-equals-recipient");
  if (input.tokenProgram !== FAUCET_TOKEN_PROGRAM ||
      TOKEN_PROGRAM_ADDRESS !== FAUCET_TOKEN_PROGRAM) fail("invalid-token-program");
  const tokenProgram = address(input.tokenProgram);

  validateUniqueMints(input.sourceAccounts, "invalid-mint");
  validateUniqueMints(input.recipientAccounts, "invalid-mint");

  const setup: Instruction[] = [];
  const transfers: Instruction[] = [];
  const metadata: FaucetPayoutTransferMetadata[] = [];

  for (const token of FAUCET_TOKENS) {
    const source = input.sourceAccounts.find((item) => item.mint === token.mint)!;
    const destinationState = input.recipientAccounts.find((item) => item.mint === token.mint)!;
    if (!source.exists || source.owner !== input.distributor ||
        typeof source.balance !== "bigint" || source.balance < BigInt(0)) {
      fail("invalid-source-account");
    }
    const sourceAddress = requireAddress(source.address, "invalid-source-account");
    if (source.balance < token.perClaimAtoms) fail("insufficient-balance");

    const [ata] = await findAssociatedTokenPda({
      owner: recipient,
      tokenProgram,
      mint: address(token.mint),
    });
    if (!isValidSolanaAddress(ata)) fail("invalid-recipient-ata");
    if (destinationState.address !== null &&
        (!isValidSolanaAddress(destinationState.address) ||
         destinationState.address !== ata)) fail("invalid-recipient-ata");
    if (destinationState.exists && destinationState.address === null) fail("invalid-recipient-ata");

    if (!destinationState.exists) {
      setup.push(createAssociatedTokenInstruction(distributor, ata, recipient, address(token.mint), tokenProgram));
    }

    transfers.push(getTransferCheckedInstruction({
      source: sourceAddress,
      mint: address(token.mint),
      destination: ata,
      authority: distributor,
      amount: token.perClaimAtoms,
      decimals: FAUCET_DECIMALS,
    }, { programAddress: tokenProgram }));
    metadata.push({
      symbol: token.symbol,
      mint: token.mint,
      source: source.address,
      destination: ata,
      atoms: token.perClaimAtoms.toString(),
      amount: atomsToDisplay(token.perClaimAtoms),
      decimals: FAUCET_DECIMALS,
    });
  }

  // The distributor is fee payer and pays ATA rent; the recipient may hold zero
  // SOL and own no ATAs. No caller-supplied amount can reach this instruction.
  const solTransfer = createTransferSolInstruction(distributor, recipient);

  return Object.freeze({
    instructions: Object.freeze([...setup, ...transfers, solTransfer]),
    feePayer: input.distributor,
    authority: input.distributor,
    recipient: input.recipient,
    tokenProgram: input.tokenProgram,
    genesisHash: DIRECT_DEVNET_GENESIS_HASH,
    transfers: Object.freeze(metadata),
    solTransfer: Object.freeze({
      source: input.distributor,
      destination: input.recipient,
      lamports: FAUCET_SOL_LAMPORTS.toString(),
    }),
  });
}
