"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import { snapshotStatus, type Snapshot } from "@/lib/xstocks/view.mts";
export function useSnapshotStatus(snapshot: Snapshot) {
  // Deterministic SSR/hydration; the browser clock is read only in the effect.
  const [now, setNow] = useState(snapshot.fetchedAt ?? 0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return snapshotStatus(snapshot, now);
}
export default function CatalogStatus({ snapshot, status }: { snapshot: Snapshot; status: ReturnType<typeof snapshotStatus> }) {
  const { t, date } = getI18n();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return <div className="broker-catalogStatus">
    <p className="broker-secondary" role="status">{t(`broker.catalog.${status}`)} · {t(`broker.catalog.${snapshot.environment}`)}
      {snapshot.fetchedAt !== null && <> · {t("broker.catalog.checked")}: {date(new Date(snapshot.fetchedAt), { dateStyle: "short", timeStyle: "short" })}</>}
    </p>
    <button className="broker-back" disabled={pending} onClick={() => startTransition(() => router.refresh())}>{t(pending ? "broker.catalog.loading" : "broker.catalog.refresh")}</button>
  </div>;
}
export function CatalogContent({ snapshot, children }: { snapshot: Snapshot; children: React.ReactNode }) {
  const status = useSnapshotStatus(snapshot);
  return <><CatalogStatus snapshot={snapshot} status={status} />{status !== "error" && children}</>;
}
