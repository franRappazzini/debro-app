"use client";
import { useEffect, useState } from "react";
import { useQueryClient, useIsFetching } from "@tanstack/react-query";
import { catalogOptions } from "@/lib/data/queries.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import { snapshotStatus, type Snapshot } from "@/lib/xstocks/view.mts";
import Icon from "./icons";
export function useSnapshotStatus(snapshot: Snapshot) {
  // Deterministic SSR/hydration; the browser clock is read only in the effect.
  const [now, setNow] = useState(snapshot.fetchedAt ?? 0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return snapshotStatus(snapshot, now);
}
export default function CatalogStatus({ snapshot, status, back }: { snapshot: Snapshot; status: ReturnType<typeof snapshotStatus>; back?: React.ReactNode }) {
  const { t, date } = getI18n();
  const client = useQueryClient();
  const pending = useIsFetching({ queryKey: catalogOptions.queryKey }) > 0;
  const refresh = <button className="broker-refresh" disabled={pending} aria-busy={pending} onClick={() => { void client.invalidateQueries({ queryKey: catalogOptions.queryKey }); }}><Icon name="refresh" /><span>{t("broker.catalog.refresh")}</span><span className="sr-only" role="status">{pending ? t("broker.catalog.loading") : ""}</span></button>;
  const metadata =
    <p className="broker-secondary" role="status">{t(`broker.catalog.${status}`)} · {t(`broker.catalog.${snapshot.environment}`)}
      {snapshot.fetchedAt !== null && <> · {t("broker.catalog.checked")}: {date(new Date(snapshot.fetchedAt), { dateStyle: "short", timeStyle: "short" })} UTC</>}
    </p>;
  return back ? <div className="broker-detailUtilities"><div className="broker-utilityRow">{back}{refresh}</div>{metadata}</div> : <div className="broker-catalogStatus">{metadata}{refresh}</div>;
}
export function CatalogContent({ snapshot, children, back }: { snapshot: Snapshot; children: React.ReactNode; back?: React.ReactNode }) {
  const status = useSnapshotStatus(snapshot);
  return <><CatalogStatus snapshot={snapshot} status={status} back={back} />{status !== "error" && children}</>;
}
