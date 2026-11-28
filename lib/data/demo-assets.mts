import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { DirectSnapshotDTO } from "../debro-direct/types.mts";

/**
 * Demo-asset balances for one selected Solana wallet.
 *
 * This reuses the existing read-only Devnet snapshot endpoint; DeBro Demo
 * mints are separate from the verified xStocks catalog, so they are queried by
 * wallet and never merged into portfolio positions. The query key includes the
 * wallet so cached balances can never be shown for a different wallet.
 */
export function demoAssetsOptions(wallet: string) {
  const queryKey = ["demo-assets", wallet] as const;
  return queryOptions({
    queryKey,
    queryFn: async ({ signal }): Promise<DirectSnapshotDTO> => {
      const response = await fetch(
        `/api/debro-direct/snapshot?wallet=${encodeURIComponent(wallet)}`,
        { cache: "no-store", credentials: "same-origin", signal },
      );
      if (!response.ok) throw new Error("demo-assets-unavailable");
      const snapshot = await response.json() as DirectSnapshotDTO;
      if (snapshot.walletAddress !== wallet || snapshot.network !== "devnet") {
        throw new Error("demo-assets-mismatch");
      }
      return snapshot;
    },
    // A snapshot is only useful briefly; focus refetch keeps Home/Portfolio
    // current after a claim or trade without high-frequency RPC polling.
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: true,
    // Pauses automatically while the tab is hidden (TanStack default).
    refetchInterval: 60_000,
  });
}

export const demoAssetsQueryKey = (wallet: string | null) =>
  ["demo-assets", wallet ?? ""] as const;

/**
 * Refresh balances after a confirmed faucet claim or finalized trade. Only the
 * affected wallet's snapshot is invalidated, so an unrelated wallet keeps its
 * cached state and no extra RPC read is issued for it.
 */
export function invalidateDemoAssets(client: QueryClient, wallet: string | null): void {
  if (!wallet) return;
  void client.invalidateQueries({ queryKey: demoAssetsQueryKey(wallet) });
}

// A confirmed faucet claim or finalized trade publishes this event so the
// active Home/Portfolio view refreshes its wallet-scoped balances immediately,
// without either page polling RPC or importing the claim controls.
export const DEMO_ASSETS_CHANGED = "debro:demo-assets-changed";

export function announceDemoAssetsChanged(wallet: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(DEMO_ASSETS_CHANGED, { detail: wallet }));
}
