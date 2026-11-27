"use client";

import { getI18n } from "@/lib/i18n/index.mts";

export type ProgressPhase =
  | "preparing" | "account" | "approval" | "submitting" | "submitted" | "confirming" | "success" | "failure";

export type ProgressContext = "order" | "account" | "cancel" | "faucet";

/** Pure copy mapping so status updates stay consistent across every operation. */
export function progressTitle(phase: ProgressPhase, context: ProgressContext): string {
  const { t } = getI18n();
  switch (phase) {
    case "preparing": return t("direct.progress.preparing");
    case "account": return t("direct.progress.account");
    case "approval": return context === "account"
      ? t("direct.progress.accountApproval") : t("direct.progress.approval");
    case "submitting": return t("direct.progress.submitting");
    case "submitted": return t("demo.toastSubmitted");
    case "confirming": return t("direct.progress.confirming");
    case "success": return t("direct.progress.success");
    case "failure": return t("direct.progress.failure");
  }
}

export default function TransactionProgress({ phase, context = "order", message, error,
  signature, longWait, onRetry, onDismiss, toast, step }: {
  phase: ProgressPhase;
  toast?: boolean;
  step?: string;
  context?: ProgressContext;
  message?: string | null;
  error?: string | null;
  signature?: string | null;
  longWait?: boolean;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  const { t } = getI18n();
  const active = phase === "preparing" || phase === "account" || phase === "approval" ||
    phase === "submitting" || phase === "submitted" || phase === "confirming";
  const title = toast && (phase === "preparing" || phase === "account" ? t("demo.toastPreparing")
    : phase === "approval" ? t("demo.toastApproval")
      : phase === "confirming" ? t("demo.toastConfirming") : null);
  return <section className={`direct-progress direct-progress-${phase}${toast ? " direct-toast" : ""}`} role={phase === "failure" ? "alert" : "status"}
    aria-live={phase === "failure" ? "assertive" : "polite"} aria-busy={toast ? undefined : active}>
    <span className="direct-progressIcon" aria-hidden="true">
      {active ? <span className="direct-spinner" /> : phase === "success" ? "✓" : "!"}
    </span>
    <div className="direct-progressBody">
      {step && <span className="direct-toastStep">{step}</span>}
      <strong>{message ?? (error ? error : title || progressTitle(phase, context))}</strong>
      {longWait && active && <p className="direct-note">{t(toast ? "demo.pendingPaused" : "direct.progress.longWait")}</p>}
      {error && message && error !== message && <p className="direct-note">{error}</p>}
      {signature && <a className="direct-meta" href={"https://explorer.solana.com/tx/" + signature + "?cluster=devnet"}
        target="_blank" rel="noreferrer">{t("direct.trade.signature")} ↗</a>}
      {(onRetry || onDismiss) && <div className="direct-actions">
        {onRetry && <button type="button" className="direct-button" onClick={onRetry}>{t("direct.progress.retry")}</button>}
        {onDismiss && <button type="button" className="direct-button direct-buttonSecondary" onClick={onDismiss}>{t("direct.progress.dismiss")}</button>}
      </div>}
    </div>
  </section>;
}
