import { requireIdentity } from "@/lib/auth/server";
import PortfolioTable from "@/app/broker/portfolio-table";
import VerifiedLayout from "@/app/broker/verified-layout";
import { Suspense } from "react";
import AuthStatus from "@/app/auth/status";

export default function Portfolio() {
  return <Suspense fallback={<AuthStatus />}><PortfolioEntry /></Suspense>;
}

async function PortfolioEntry() {
  await requireIdentity("/portfolio");
  return <VerifiedLayout destination="/portfolio"><main id="main-content" tabIndex={-1} className="broker-main portfolio-page"><PortfolioTable /></main></VerifiedLayout>;
}
