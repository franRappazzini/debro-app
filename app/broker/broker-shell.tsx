"use client";
import { getI18n } from "@/lib/i18n/index.mts";
import { ApplicationShell } from "@/components/shell";
import Account from "./account";
import { PreviewHistory } from "./navigation-history";
import { useActiveNavigation } from "./active-navigation";
/**
 * Broker chrome. Layout, header and navigation come from the shared shell;
 * only the existing demo/workspace notice is page-specific and stays here.
 */
export default function BrokerShell({ children, search }: { children: React.ReactNode; search: React.ReactNode }) {
  const { t } = getI18n();
  const active = useActiveNavigation();
  const workspace = active === "portfolio" || active === "home";
  return (
    <ApplicationShell
      search={search}
      account={<Account />}
      notice={
        <div className="broker-demo">
          <span>{t(workspace ? "broker.portfolio.workspace" : "broker.demo")}</span>
          <p>{t(workspace ? "broker.portfolio.description" : "broker.demo.description")}</p>
        </div>
      }
    >
      <PreviewHistory>{children}</PreviewHistory>
    </ApplicationShell>
  );
}
