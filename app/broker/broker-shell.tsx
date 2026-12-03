"use client";
import { getI18n } from "@/lib/i18n/index.mts";
import { ApplicationShell } from "@/components/shell";
import { PreviewHistory } from "./navigation-history";
import { useActiveNavigation } from "./active-navigation";
/**
 * Broker chrome. Layout, header and navigation come from the shared shell;
 * only the existing demo/workspace notice is page-specific and stays here.
 */
export default function BrokerShell({ children, search, account }: { children: React.ReactNode; search: React.ReactNode; account?: React.ReactNode }) {
  const { t } = getI18n();
  const active = useActiveNavigation();
  const mainnet = process.env.NEXT_PUBLIC_DEBRO_CANARY === "true";
  const marketContext = t(mainnet ? "market.contextCanary" : "market.context");
  const portfolioContext = t(mainnet ? "broker.portfolio.mainnetDescription" : "broker.portfolio.description");
  const workspace = active === "portfolio" || active === "home";
  const workspaceLabel = t(mainnet ? "broker.portfolio.mainnetWorkspace" : "broker.portfolio.workspace");
  const marketLabel = t(mainnet ? "broker.portfolio.mainnetEnvironment" : "broker.demo");
  return (
    <ApplicationShell
      search={search}
      account={account}
      notice={
        <div className="broker-demo">
          <span>{workspace ? workspaceLabel : marketLabel}</span>
          <p>{active === "home" && !mainnet ? `${portfolioContext} ${marketContext}` : workspace ? portfolioContext : marketContext}</p>
        </div>
      }
    >
      <PreviewHistory>{children}</PreviewHistory>
    </ApplicationShell>
  );
}
