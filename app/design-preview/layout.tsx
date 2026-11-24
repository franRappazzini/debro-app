import type { Metadata } from "next";
import { getI18n } from "@/lib/i18n/index.mts";
import BrokerShell from "./broker-shell";
import "./broker.css";
export function generateMetadata(): Metadata {
  const { t } = getI18n();
  return { title: t("broker.meta.title"), description: t("broker.meta.description"), robots: { index: false, follow: false } };
}
export default function Layout({ children }: { children: React.ReactNode }) { return <BrokerShell>{children}</BrokerShell>; }
