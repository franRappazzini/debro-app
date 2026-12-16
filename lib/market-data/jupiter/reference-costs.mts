import { walletNetworks } from "../../portfolio/networks.mts";
import { SOL_FEE_MINT } from "../../transactions/jupiter-economics.mts";
import type { JupiterCostReference } from "../../transactions/settled-cost-reference.mts";
import { tokenPrograms } from "../../xstocks/catalog.mts";
import { marketObservationPolicies, type MarketObservation } from "../observation-cache.mts";
import type { createJupiterMarketAdapters } from "./adapter.mts";
import type { JupiterPrice } from "./records.mts";
import type { VerifiedPriceBasis } from "./valuation.mts";

const mainnet = walletNetworks.mainnet;
const maxObservationAge = 120_000;

/** Candidate reference source. The caller supplies the shared adapter and independently verified price evidence. */
export async function readJupiterReferenceCosts({
  price, basisForPrice, now = Date.now, signal,
}: {
  price: ReturnType<typeof createJupiterMarketAdapters>["price"];
  basisForPrice: (observation: MarketObservation<JupiterPrice>, signal?: AbortSignal) =>
    Promise<VerifiedPriceBasis | null> | VerifiedPriceBasis | null;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<JupiterCostReference> {
  const observations = await price([SOL_FEE_MINT, mainnet.usdcMint], signal);

  async function reference(mint: string, decimals: number, tokenProgram: string) {
    const row = observations.find(result => result.mint === mint);
    if (row?.status !== "fresh") return null;
    const observation = row.observation;
    const { value, retrievedAt } = observation;
    const { identity, blockId, usdPrice } = value;
    if (value.provider !== "jupiter" || value.schema !== "price-v3" || blockId === null ||
        identity.cluster !== mainnet.cluster || identity.mint !== mint ||
        identity.decimals !== decimals || identity.tokenProgram !== tokenProgram) return null;
    let proof: VerifiedPriceBasis | null;
    try {
      proof = await basisForPrice(observation, signal);
    } catch {
      signal?.throwIfAborted();
      return null;
    }
    signal?.throwIfAborted();
    if (!proof || proof.kind !== "raw" && proof.multiplier !== 1 || proof.blockId !== blockId ||
        proof.identity.cluster !== identity.cluster || proof.identity.mint !== mint ||
        proof.identity.decimals !== decimals || proof.identity.tokenProgram !== tokenProgram ||
        !Number.isSafeInteger(proof.observedAt) || !Number.isSafeInteger(proof.validUntil) ||
        proof.observedAt < 0 || proof.observedAt > retrievedAt) return null;
    const validUntil = Math.min(proof.validUntil, proof.observedAt + maxObservationAge,
      retrievedAt + marketObservationPolicies.price.freshMs);
    const checkedAt = now();
    return retrievedAt <= checkedAt && validUntil > checkedAt
      ? { usdPrice, observedAt: proof.observedAt, validUntil } : null;
  }

  const [sol, usdc] = await Promise.all([
    reference(SOL_FEE_MINT, 9, tokenPrograms[0]),
    reference(mainnet.usdcMint, mainnet.usdcDecimals, mainnet.usdcProgram),
  ]);
  return { provider: "jupiter-price-v3", sol, usdc };
}
