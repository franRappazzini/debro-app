import { address, createSolanaRpc } from "@solana/kit";
import type { VerifiedAsset } from "../market-data/verified-assets.mts";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { clockAddress, readMintAmountEvidence, readMintClock } from "../xstocks/mint-amounts.mts";

const network = walletNetworks.mainnet;

export function createQuoteMintReader(
  rpc: Pick<ReturnType<typeof createSolanaRpc>, "getGenesisHash" | "getMultipleAccounts"> = createSolanaRpc(network.rpcUrl),
  now = Date.now,
) {
  return async (asset: Pick<VerifiedAsset, "mint" | "decimals" | "tokenProgram">) => {
    const abortSignal = AbortSignal.timeout(3_000);
    await assertRpcNetwork(rpc, network, abortSignal);
    const response = await rpc.getMultipleAccounts([address(network.usdcMint), address(asset.mint), address(clockAddress)], {
      commitment: "finalized",
      encoding: "jsonParsed",
    }).send({ abortSignal });
    if (response.value.length !== 3) throw new Error("Incomplete quote mints");
    const clock = readMintClock(response.value[2], response.context.slot, now());
    const usdc = readMintAmountEvidence(response.value[0], {
      cluster: network.cluster, mint: network.usdcMint, decimals: network.usdcDecimals, tokenProgram: network.usdcProgram,
    }, clock);
    const xstock = readMintAmountEvidence(response.value[1], { ...asset, cluster: network.cluster }, clock);
    return { usdc, xstock };
  };
}
