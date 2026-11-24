import { requireIdentity } from "@/lib/auth/server";
import AuthStatus from "@/app/auth/status";
import { Suspense } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import PortfolioTable from "../portfolio-table";
export default function Portfolio() {
  return <Suspense fallback={<AuthStatus />}><ProtectedPortfolio /></Suspense>;
}
async function ProtectedPortfolio() {
  await requireIdentity("/design-preview/portfolio");
  return <main id="main-content" tabIndex={-1} className="broker-main"><h1>{getI18n().t("broker.nav.portfolio")}</h1><PortfolioTable /></main>;
}
