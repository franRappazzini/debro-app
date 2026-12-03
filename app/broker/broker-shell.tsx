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
  const workspace = active === "portfolio" || active === "home";
  return (
    <ApplicationShell
      search={search}
      account={account}
      notice={
        <div className="broker-demo">
          <span>{t(workspace ? "broker.portfolio.workspace" : "broker.demo")}</span>
          <p>{active === "portfolio" ? t("broker.portfolio.description") : active === "home" ? `${t("broker.portfolio.description")} ${t(process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "market.contextCanary" : "market.context")}` : t(process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "market.contextCanary" : "market.context")}</p>
        </div>
      }
    >
      <PreviewHistory>{children}</PreviewHistory>
    </ApplicationShell>
  );
}
