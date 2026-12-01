import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireIdentity } from "@/lib/auth/server";
import HomeOverview from "@/app/broker/home-overview";
import VerifiedLayout from "@/app/broker/verified-layout";
import AuthStatus from "@/app/auth/status";

export default function Home(props: PageProps<"/">) {
  return <Suspense fallback={<AuthStatus />}><HomeEntry {...props} /></Suspense>;
}

async function HomeEntry(props: PageProps<"/">) {
  const params = await props.searchParams;
  const callback = params.privy_oauth_code || params.privy_oauth_state || params.privy_oauth_provider;
  if (callback) {
    const login = new URL("/login", "https://debro.invalid");
    for (const key of ["privy_oauth_code", "privy_oauth_state", "privy_oauth_provider", "next"] as const) {
      const value = params[key];
      if (typeof value === "string") login.searchParams.set(key, value);
    }
    redirect(`${login.pathname}${login.search}`);
  }
  await requireIdentity("/");
  return <VerifiedLayout destination="/"><main id="main-content" tabIndex={-1} className="broker-main"><HomeOverview /></main></VerifiedLayout>;
}
