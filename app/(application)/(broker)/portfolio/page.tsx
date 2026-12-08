import { requireIdentity } from "@/lib/auth/server";
import PortfolioTable from "@/app/broker/portfolio-table";
import InvestmentHistory from "@/app/broker/investment-history";
import VerifiedLayout from "@/app/broker/verified-layout";

export default function Portfolio() {
  return <PortfolioEntry />;
}

async function PortfolioEntry() {
  await requireIdentity("/portfolio");
  return <VerifiedLayout destination="/portfolio"><main id="main-content" tabIndex={-1} className="broker-main portfolio-page"><PortfolioTable /><InvestmentHistory /></main></VerifiedLayout>;
}
