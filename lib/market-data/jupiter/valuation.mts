import { mintQuantityRatio, type MintAmountEvidence, type MintIdentity } from "../../xstocks/mint-amounts.mts";
import { decimalRatio } from "../decimal-ratio.mts";
import type { MarketObservation } from "../observation-cache.mts";
import type { JupiterPrice } from "./records.mts";

export type VerifiedPriceBasis = {
  identity: MintIdentity;
  blockId: number;
  observedAt: number;
  validUntil: number;
} & ({ kind: "raw" } | { kind: "scaled"; multiplier: number });

function sameMint(a: MintIdentity, b: MintIdentity) {
  return a.cluster === b.cluster && a.mint === b.mint && a.decimals === b.decimals && a.tokenProgram === b.tokenProgram;
}

/**
 * No provider response proves its Token-2022 valuation basis. A separate
 * verified observation must establish the exact provider block, recency and
 * unit compatibility before multiplying any holding by the indicative price.
 */
export function exactJupiterIndicativeValue({
  price, atoms, quantityEvidence, basis, now,
}: {
  price: MarketObservation<JupiterPrice>;
  atoms: string;
  quantityEvidence: MintAmountEvidence;
  basis: VerifiedPriceBasis | null;
  now: number;
}): { numerator: bigint; denominator: bigint } | null {
  const { blockId, identity, usdPrice } = price.value;
  if (!basis || blockId === null || basis.blockId !== blockId ||
      !Number.isSafeInteger(basis.observedAt) || !Number.isSafeInteger(basis.validUntil) ||
      price.retrievedAt > now || basis.observedAt < 0 || basis.observedAt > price.retrievedAt ||
      now >= basis.validUntil || (basis.kind === "scaled" && basis.multiplier !== quantityEvidence.multiplier) ||
      !sameMint(identity, basis.identity) || !sameMint(identity, quantityEvidence)) {
    return null;
  }
  const priceRatio = decimalRatio(usdPrice);
  if (!priceRatio) return null;
  try {
    const quantity = mintQuantityRatio(atoms, basis.kind === "raw"
      ? { ...quantityEvidence, scaled: false, multiplier: 1 }
      : quantityEvidence, now);
    return {
      numerator: quantity.numerator * priceRatio.numerator,
      denominator: quantity.denominator * priceRatio.denominator,
    };
  } catch {
    return null;
  }
}
