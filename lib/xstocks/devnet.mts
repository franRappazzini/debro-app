import { address, createSolanaRpc } from "@solana/kit";
import { object, parseMint, type MintInfo } from "./catalog.mts";

export const devnetGenesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
// Fixed endpoint: no user-controlled RPC URL or implicit Mainnet fallback.
export function createDevnetMintVerifier(rpc = createSolanaRpc("https://api.devnet.solana.com")) {
  return async (mints: readonly string[]): Promise<readonly (MintInfo | null)[]> => {
    const abortSignal = AbortSignal.timeout(15_000);
    if (await rpc.getGenesisHash().send({ abortSignal }) !== devnetGenesis) throw new Error("Wrong RPC cluster");
    const infos: (MintInfo | null)[] = [];
    for (let offset = 0; offset < mints.length; offset += 100) {
      const batch = mints.slice(offset, offset + 100);
      const response = await rpc.getMultipleAccounts(batch.map(mint => address(mint)), { encoding: "jsonParsed", commitment: "finalized" }).send({ abortSignal });
      const result = object(response);
      if (!Array.isArray(result.value) || result.value.length !== batch.length) throw new Error("Invalid RPC response");
      infos.push(...result.value.map(parseMint));
    }
    return infos;
  };
}
