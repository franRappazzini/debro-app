import type { Asset, Catalog } from "./catalog.mts";
export const referencePriceMs = 30_000;
// Informational display bound only: never used for execution or settlement.
// Reuses the existing five-minute catalog display window; no provider SLA is implied.
export const stalePriceMs = 300_000;
export type PriceSource = "stage" | "development";
export function referencePriceExpiry(receivedAt: number | null, checkedAt: number, clientNow: number) {
  const age = receivedAt === null ? referencePriceMs : Math.max(0, checkedAt - receivedAt);
  return clientNow + Math.max(0, referencePriceMs - age);
}
export function stalePriceExpiry(receivedAt: number | null, checkedAt: number, clientNow: number) {
  const age = receivedAt === null ? stalePriceMs : Math.max(0, checkedAt - receivedAt);
  return clientNow + Math.max(0, stalePriceMs - age);
}
export type Snapshot = Pick<Catalog, "status" | "fetchedAt" | "environment" | "cluster">;
export function catalogSnapshot({ status, fetchedAt, environment, cluster }: Snapshot): Snapshot {
  return { status, fetchedAt, environment, cluster };
}
// Keep this module browser-safe; provider adapters and Kit stay on the server.
export function snapshotStatus(snapshot: Snapshot, now: number): Catalog["status"] {
  if (snapshot.fetchedAt === null || snapshot.status === "error" || now - snapshot.fetchedAt > 300_000) return "error";
  return snapshot.status === "stale" || now - snapshot.fetchedAt >= 60_000 ? "stale" : "fresh";
}
export function searchCatalog(query: string, assets: readonly Asset[]) {
  const normalized = query.trim().toLocaleLowerCase("en");
  return normalized ? assets.filter(asset => `${asset.ticker} ${asset.name} ${asset.underlying}`.toLocaleLowerCase("en").includes(normalized)) : [];
}
