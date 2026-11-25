import type { Metadata, Viewport } from "next";
import { getI18n } from "@/lib/i18n/index.mts";
import BrokerShell from "./broker-shell";
import CatalogSearch, { SearchLoading } from "./catalog-search";
import { Suspense } from "react";
import { requireIdentity } from "@/lib/auth/server";
import BrokerSession from "../auth/broker-session";
import AuthStatus from "../auth/status";
import "./broker.css";
export const viewport: Viewport = { width: "device-width", initialScale: 1, interactiveWidget: "resizes-content", viewportFit: "cover" };
export function generateMetadata(): Metadata {
  const { t } = getI18n();
  return { title: t("broker.meta.title"), description: t("broker.meta.description"), robots: { index: false, follow: false } };
}
export default function Layout({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<AuthStatus />}><VerifiedShell>{children}</VerifiedShell></Suspense>;
}
async function VerifiedShell({ children }: { children: React.ReactNode }) {
  const identity = await requireIdentity("/design-preview");
  return <BrokerSession key={identity.userId} userId={identity.userId} initialExpiresAt={identity.expiresAt}><BrokerShell search={<Suspense fallback={<SearchLoading />}><CatalogSearch /></Suspense>}>{children}</BrokerShell></BrokerSession>;
}
