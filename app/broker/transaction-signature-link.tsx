import type { ReactNode } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { transactionExplorerUrl } from "@/lib/portfolio/transfer-preview.mts";

export default function TransactionSignatureLink({ signature, cluster, label, fallback = null }: {
  signature: unknown;
  cluster: "mainnet" | "devnet";
  label: string;
  fallback?: ReactNode;
}) {
  if (typeof signature !== "string") return fallback;
  const href = transactionExplorerUrl(signature, cluster);
  if (!href) return fallback;

  const short = `${signature.slice(0, 6)}…${signature.slice(-6)}`;
  const { t } = getI18n();
  return <a className="transaction-signature-link" href={href} target="_blank" rel="noopener noreferrer"
    aria-label={`${label} · ${short} · ${t("history.opensExplorer")}`}>
    <span className="transaction-signature-link__value">{short}</span><span aria-hidden="true">↗</span>
  </a>;
}
