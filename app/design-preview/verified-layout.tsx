import BrokerShell from "./broker-shell";
import CatalogSearch, { SearchLoading } from "./catalog-search";
import { Suspense } from "react";
import { requestIdentity } from "@/lib/auth/server";
import BrokerSession from "../auth/broker-session";
import AuthStatus from "../auth/status";
import { getI18n } from "@/lib/i18n/index.mts";
import { DirectWalletProvider } from "@/lib/debro-direct/wallet/privy-adapter";
export default function Layout({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<AuthStatus />}><VerifiedShell>{children}</VerifiedShell></Suspense>;
}
async function VerifiedShell({ children }: { children: React.ReactNode }) {
  const identity = await requestIdentity();
  // Each page verifies its own request and redirects to login with its own path.
  if (!identity) return children;
  return <><a className="skip-link" href="#main-content">{getI18n().t("accessibility.skipToContent")}</a><BrokerSession key={identity.userId} userId={identity.userId} initialExpiresAt={identity.expiresAt}>
    <DirectWalletProvider><BrokerShell search={<Suspense fallback={<SearchLoading />}><CatalogSearch /></Suspense>}>{children}</BrokerShell></DirectWalletProvider>
  </BrokerSession></>;
}
