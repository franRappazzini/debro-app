import { Suspense } from "react";
import BrokerSession from "@/app/auth/broker-session";
import BrokerShell from "@/app/broker/broker-shell";
import { MarketDataClock } from "@/app/broker/market-query";
import CatalogSearch, { SearchLoading } from "@/app/broker/catalog-search";
import Account from "@/app/broker/account";
import { requestIdentity } from "@/lib/auth/server";
import { sessionCacheScope } from "@/lib/auth/identity.mts";
import AuthStatus from "@/app/auth/status";

export default function BrokerLayout({ children }: { children: React.ReactNode }) {
  // Keep the neutral initial-load fallback here. Page-level auth fallbacks
  // replace already visible content on every request-time navigation.
  return <Suspense fallback={<AuthStatus />}>
    <BrokerEntry>{children}</BrokerEntry>
  </Suspense>;
}

async function BrokerEntry({ children }: { children: React.ReactNode }) {
  const identity = await requestIdentity();
  if (!identity) {
    return <BrokerShell search={null} account={null}>{children}</BrokerShell>;
  }
  const cacheScope = sessionCacheScope(identity);
  return (
    <BrokerSession key={cacheScope} cacheScope={cacheScope} userId={identity.userId} initialExpiresAt={identity.expiresAt}>
      <MarketDataClock />
      <BrokerShell
        search={<Suspense fallback={<SearchLoading />}><CatalogSearch /></Suspense>}
        account={<Account />}
      >
        {children}
      </BrokerShell>
    </BrokerSession>
  );
}
