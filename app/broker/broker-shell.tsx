"use client";
import { getI18n } from "@/lib/i18n/index.mts";
import { ApplicationShell, EnvironmentBadge } from "@/components/shell";
import { PreviewHistory } from "./navigation-history";
import { useDevelopmentMainnetReads } from "@/app/auth/chain";
/**
 * Broker chrome. Layout, header and navigation come from the shared shell.
 * Mainnet is identified once in the header; other environments keep a concise
 * demo notice so read-only Devnet data is never presented as real-money use.
 */
export default function BrokerShell({ children, search, account }: { children: React.ReactNode; search: React.ReactNode; account?: React.ReactNode }) {
  const { t } = getI18n();
  const mainnetReads = useDevelopmentMainnetReads();
  const mainnet = mainnetReads || process.env.NEXT_PUBLIC_DEBRO_CANARY === "true";
  return (
    <ApplicationShell
      search={search}
      account={account}
      badge={mainnet
        ? <EnvironmentBadge label={t(mainnetReads ? "environment.mainnetReadOnly" : "environment.mainnetBeta")}
            description={t(mainnetReads ? "broker.demo.description" : "environment.mainnetBetaDescription")} />
        : undefined}
      notice={mainnet
        ? undefined
        : <div className="broker-demo"><span>{t("broker.demo")}</span><p>{t("broker.demo.description")}</p></div>}
    >
      <PreviewHistory>{children}</PreviewHistory>
    </ApplicationShell>
  );
}
