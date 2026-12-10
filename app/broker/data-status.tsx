import type { ReactNode } from "react";
import { getI18n } from "@/lib/i18n/index.mts";

/**
 * Compact, collapsed provenance for a data panel: observation time and any
 * source/valuation note. Normal states keep the summary only; the details stay
 * reachable by keyboard and touch instead of occupying the page permanently.
 */
export default function DataStatus({ checkedAt, note, children }: { checkedAt?: number | null; note?: string; children?: ReactNode }) {
  const { t, date } = getI18n();
  if (checkedAt == null && !note && !children) return null;
  return <details className="data-status">
    <summary className="data-status__summary">{t("data.status")}</summary>
    <div className="data-status__body">
      {checkedAt != null && <p>{t("data.updated")}: <time dateTime={new Date(checkedAt).toISOString()}>{date(new Date(checkedAt), { dateStyle: "short", timeStyle: "short" })} UTC</time></p>}
      {note && <p>{note}</p>}
      {children}
    </div>
  </details>;
}
