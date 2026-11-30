import BrokerShell from "./broker-shell";
import CatalogSearch, { SearchLoading } from "./catalog-search";
import { Suspense } from "react";
import { requireIdentity } from "@/lib/auth/server";
import BrokerSession from "../auth/broker-session";
import AuthStatus from "../auth/status";
export default function Layout({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<AuthStatus />}><VerifiedShell>{children}</VerifiedShell></Suspense>;
}
async function VerifiedShell({ children }: { children: React.ReactNode }) {
  const identity = await requireIdentity("/design-preview");
  // The skip link is rendered once by ApplicationShell (first focusable node in
  // the shell). Rendering another here duplicated it on every authenticated page.
  return <BrokerSession key={identity.userId} userId={identity.userId} initialExpiresAt={identity.expiresAt}><BrokerShell search={<Suspense fallback={<SearchLoading />}><CatalogSearch /></Suspense>}>{children}</BrokerShell></BrokerSession>;
}
