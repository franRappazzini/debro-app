import { Suspense } from "react";
import { redirect } from "next/navigation";
import Access from "@/app/auth/access";
import AuthStatus from "@/app/auth/status";
import { requestIdentity } from "@/lib/auth/server";
import { brokerDestination } from "@/lib/auth/navigation.mts";
import { getI18n } from "@/lib/i18n/index.mts";

export const metadata = { robots: { index: false, follow: false } };

export default function Login(props: PageProps<"/login">) {
  return <><a className="skip-link" href="#main-content">{getI18n().t("accessibility.skipToContent")}</a><Suspense fallback={<AuthStatus />}><LoginEntry {...props} /></Suspense></>;
}

async function LoginEntry({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const destination = brokerDestination(params.next);
  // OAuth callbacks are public only here; Privy must consume its own parameters.
  const callback = params.privy_oauth_code || params.privy_oauth_state || params.privy_oauth_provider;
  if (!callback && await requestIdentity()) redirect(destination);
  return <Access destination={destination} />;
}
