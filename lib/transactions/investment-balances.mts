import type { VerifiedAsset } from "../market-data/verified-assets.mts";
import type { createCanaryReader } from "./mainnet-canary.mts";

export function createInvestmentBalances(reader: ReturnType<typeof createCanaryReader>, canConfirm: () => boolean) {
  return async (token: string, wallet: string, asset: VerifiedAsset,
    identity?: Awaited<ReturnType<typeof reader.authorize>>) => {
    const balance = await reader.balance(token, wallet, asset, undefined, identity);
    if (Date.now() >= balance.expiresAt) throw new Error("stale-balance-evidence");
    const { clock, ...mint } = balance.xstock.mint;
    const evidence = { cluster: "mainnet", wallet: balance.wallet,
      verifiedAt: balance.observedAt, validUntil: balance.expiresAt } as const;
    return { assetId: asset.assetId, planningAvailable: true, confirmationAvailable: canConfirm(),
      buy: { ...evidence, mint: balance.usdc.mint.mint, availableAtoms: balance.usdc.availableAtoms },
      sell: { ...evidence, mint: mint.mint, availableAtoms: balance.xstock.availableAtoms,
        mintEvidence: { ...mint, clock: { ...clock, slot: String(clock.slot), unixTimestamp: String(clock.unixTimestamp) } } },
    };
  };
}
