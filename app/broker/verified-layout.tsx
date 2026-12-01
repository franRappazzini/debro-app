import BrokerShell from "./broker-shell";
import CatalogSearch, { SearchLoading } from "./catalog-search";
import { Suspense } from "react";
import { requireIdentity } from "@/lib/auth/server";
import BrokerSession from "../auth/broker-session";
import AuthStatus from "../auth/status";
export default function Layout({ children, destination = "/" }: { children: React.ReactNode; destination?: string }) {
  return <Suspense fallback={<AuthStatus />}><VerifiedShell destination={destination}>{children}</VerifiedShell></Suspense>;
}
async function VerifiedShell({ children, destination }: { children: React.ReactNode; destination: string }) {
  const identity = await requireIdentity(destination);
  // The skip link is rendered once by ApplicationShell (first focusable node in
  // the shell). Rendering another here duplicated it on every authenticated page.
  return <BrokerSession key={identity.userId} userId={identity.userId} initialExpiresAt={identity.expiresAt}><BrokerShell search={<Suspense fallback={<SearchLoading />}><CatalogSearch /></Suspense>}>{children}</BrokerShell></BrokerSession>;
}
