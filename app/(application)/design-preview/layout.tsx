import type { Metadata, Viewport } from "next";
import { getI18n } from "@/lib/i18n/index.mts";
import "@/app/design-preview/broker.css";
import "@/app/design-preview/home.css";
import "@/app/design-preview/discover.css";
import "@/app/design-preview/portfolio.css";
import "@/components/shell/shell.css";
export const viewport: Viewport = { width: "device-width", initialScale: 1, interactiveWidget: "resizes-content", viewportFit: "cover" };
export function generateMetadata(): Metadata {
  const { t } = getI18n();
  return { title: t("broker.meta.title"), description: t("broker.meta.description"), robots: { index: false, follow: false } };
}
export default function Layout({ children }: { children: React.ReactNode }) { return children; }
