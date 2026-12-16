import type { Metadata, Viewport } from "next";
import AuthProvider from "@/app/auth/provider";
import { getI18n } from "@/lib/i18n/index.mts";
import { readDevelopmentMainnetConfiguration } from "@/lib/portfolio/development-mainnet.mts";
import { AuthCard } from "@/app/auth/status";
import "@/app/broker/broker.css";
import "@/app/broker/home.css";
import "@/app/broker/discover.css";
import "@/app/broker/portfolio.css";
import "@/components/shell/shell.css";

export const viewport: Viewport = { width: "device-width", initialScale: 1, interactiveWidget: "resizes-content", viewportFit: "cover" };

export function generateMetadata(): Metadata {
  const { t } = getI18n();
  return { title: t("broker.meta.title"), description: t("broker.meta.description"), robots: { index: false, follow: false } };
}

export default function ApplicationLayout({ children }: { children: React.ReactNode }) {
  const development = readDevelopmentMainnetConfiguration(process.env);
  if (development.status === "invalid") {
    const { t } = getI18n();
    return <AuthCard heading={t("auth.unavailableTitle")} description={t("auth.unavailable")} />;
  }
  const mainnetReads = development.status === "ready" ? { appId: development.appId, clientId: development.clientId } : undefined;
  return <AuthProvider mainnetReads={mainnetReads}>{children}</AuthProvider>;
}
