import { requireIdentity } from "@/lib/auth/server";
import PortfolioTable from "@/app/design-preview/portfolio-table";
export default async function Portfolio() {
  await requireIdentity("/design-preview/portfolio");
  return <main id="main-content" tabIndex={-1} className="broker-main portfolio-page"><PortfolioTable /></main>;
}
