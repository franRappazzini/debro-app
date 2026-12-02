import { address, createSolanaRpc } from "@solana/kit";
import type { VerifiedAsset } from "../market-data/verified-assets.mts";
import { assertRpcNetwork, walletNetworks } from "../portfolio/networks.mts";
import { clockAddress, readMintAmountEvidence, readMintClock } from "../xstocks/mint-amounts.mts";

const network = walletNetworks.mainnet;

export function createQuoteMintReader(
  rpc: Pick<ReturnType<typeof createSolanaRpc>, "getGenesisHash" | "getMultipleAccounts"> = createSolanaRpc(network.rpcUrl),
  now = Date.now,
) {
  async function read(asset: Pick<VerifiedAsset, "mint" | "decimals" | "tokenProgram">) {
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
  }

  type Evidence = Awaited<ReturnType<typeof read>>;
  const cached = new Map<string, Evidence>();
  const pending = new Map<string, Promise<Evidence>>();
  const fresh = ({ usdc, xstock }: Evidence, time: number) =>
    time >= xstock.clock.observedAt && time < Math.min(usdc.validUntil, xstock.validUntil);

  return async (asset: Parameters<typeof read>[0]): Promise<Evidence> => {
    const key = JSON.stringify([network.genesis, asset.mint, asset.tokenProgram, asset.decimals]);
    const previous = cached.get(key);
    if (previous && fresh(previous, now())) return previous;
    cached.delete(key);
    const underway = pending.get(key);
    if (underway) return underway;
    if (pending.size >= 16) throw new Error("quote-mint-read-capacity");

    const work = read(asset).then(evidence => {
      if (!fresh(evidence, now())) throw new Error("stale-quote-mint-evidence");
      if (cached.size >= 32) cached.delete(cached.keys().next().value!);
      cached.set(key, evidence);
      return evidence;
    }).finally(() => pending.delete(key));
    pending.set(key, work);
    return work;
  };
}
