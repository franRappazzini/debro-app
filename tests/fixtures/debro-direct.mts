import { address } from "@debro-direct/solana-kit";
import {
  buildInitializeMakerStateInstruction,
  compileUnsignedTransaction,
  DEVNET_CONFIG,
} from "@debro-direct/sdk";

export const fixtureMaker = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
export const fixtureBlockhash = "11111111111111111111111111111111";

/** Build a real SDK-compiled unsigned v0 transaction without any network call. */
export async function makeUnsignedFixture(feePayer: string = fixtureMaker) {
  const maker = address(feePayer);
  const action = await buildInitializeMakerStateInstruction({
    maker,
    marketAddress: DEVNET_CONFIG.marketAddress,
    programAddress: DEVNET_CONFIG.programAddress,
  });
  const prepared = {
    instructions: [action],
    actionInstruction: action,
    setupInstructions: [],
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
