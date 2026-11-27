import { address, type Instruction } from "@debro-direct/solana-kit";
import {
  buildFillOrderInstruction,
  buildInitializeMakerStateInstruction,
  compileUnsignedTransaction,
  deriveAssociatedTokenAddress,
  deriveOrderPda,
  deriveVaultPda,
  DEVNET_CONFIG,
} from "@debro-direct/sdk";

export const fixtureMaker = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
export const fixtureBlockhash = "11111111111111111111111111111111";
export const computeBudgetProgram = "ComputeBudget111111111111111111111111111111";

/** Build a real SDK-compiled unsigned v0 transaction without any network call. */
export async function makeUnsignedFixture(feePayer: string = fixtureMaker, extraSetup: readonly Instruction[] = []) {
  const maker = address(feePayer);
  const action = await buildInitializeMakerStateInstruction({
    maker,
    marketAddress: DEVNET_CONFIG.marketAddress,
    programAddress: DEVNET_CONFIG.programAddress,
  });
  const prepared = {
    instructions: [action],
    actionInstruction: action,
    setupInstructions: [...extraSetup],
    requiredSigners: [maker],
    details: { maker: String(maker) },
    warnings: [],
  };
  return compileUnsignedTransaction({
    prepared,
    feePayer,
    recentBlockhash: fixtureBlockhash,
    lastValidBlockHeight: 100,
  });
}

/** Offline 13-key/1-instruction fill shape matching the observed deployed event. */
export async function makeFillFixture(taker: string, extraSetup: readonly Instruction[] = []) {
  const takerAddress = address(taker);
  const maker = address(fixtureMaker);
  const program = address(DEVNET_CONFIG.programAddress);
  const market = address(DEVNET_CONFIG.marketAddress);
  const order = (await deriveOrderPda(market, maker, BigInt(1), program)).address;
  const vault = (await deriveVaultPda(order, program)).address;
  const ata = (owner: typeof takerAddress, mint: string) => deriveAssociatedTokenAddress(owner, address(mint));
  const action = await buildFillOrderInstruction({
    taker: takerAddress,
    maker,
    orderId: BigInt(1),
    side: "ask",
    baseLots: BigInt(1),
    mint: address(DEVNET_CONFIG.baseMint),
    baseMint: address(DEVNET_CONFIG.baseMint),
    quoteMint: address(DEVNET_CONFIG.quoteMint),
    takerBaseTokenAccount: await ata(takerAddress, DEVNET_CONFIG.baseMint),
    takerQuoteTokenAccount: await ata(takerAddress, DEVNET_CONFIG.quoteMint),
    makerBaseTokenAccount: await ata(maker, DEVNET_CONFIG.baseMint),
    makerQuoteTokenAccount: await ata(maker, DEVNET_CONFIG.quoteMint),
    marketAddress: market,
    programAddress: program,
    orderAddress: order,
    vaultAddress: vault,
  });
  const prepared = {
    instructions: [action],
    actionInstruction: action,
    setupInstructions: [...extraSetup],
    requiredSigners: [takerAddress],
    details: { maker: String(maker) },
    warnings: [],
  };
  return compileUnsignedTransaction({
    prepared,
    feePayer: taker,
    recentBlockhash: fixtureBlockhash,
    lastValidBlockHeight: 100,
  });
}

/** Offline Compute Budget instructions with fixed, non-secret test values. */
export function computeBudgetInstructions(): readonly Instruction[] {
  return [
    { programAddress: address(computeBudgetProgram), accounts: [], data: Uint8Array.of(2, 0x40, 0x0d, 0x03, 0) },
    { programAddress: address(computeBudgetProgram), accounts: [], data: Uint8Array.of(3, 0xe8, 0x03, 0, 0, 0, 0, 0, 0) },
  ];
}
