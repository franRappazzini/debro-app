import { Suspense } from "react";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import { requireIdentity } from "@/lib/auth/server";
import { readFaucetConfig } from "@/lib/debro-direct/faucet/server-config.mts";
import { checkFaucetDatabaseHealth } from "@/lib/debro-direct/faucet/database-health.mts";
import { faucetStatus } from "@/lib/debro-direct/faucet/status.mts";
import { demoMarketPath } from "@/app/design-preview/demo-market.mts";
import DemoTokensPanel from "@/app/debro-direct/demo-tokens/demo-tokens-panel";
import "@/app/debro-direct/direct.css";

export const metadata = { title: getI18n().t("demo.fundingTitle") };

export default async function DemoTokensPage() {
  await requireIdentity("/demo-tokens");
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="broker-main direct-funding">
    <Link className="broker-backLink" href={demoMarketPath}><span aria-hidden="true">←</span> {t("demo.backToMarket")}</Link>
    <header className="direct-fundingHeader">
      <h1>{t("demo.fundingTitle")}</h1>
      <p className="broker-secondary">{t("direct.faucet.intro")}</p>
    </header>
    <Suspense fallback={<p className="direct-status" role="status">{t("direct.faucet.state.loading")}</p>}>
      <FaucetSection />
    </Suspense>
    <p className="direct-footer">{t("direct.notice")}</p>
  </main>;
}

async function FaucetSection() {
  await requireIdentity("/demo-tokens");
  const config = readFaucetConfig();
  const reason = config.ok
    ? (await checkFaucetDatabaseHealth(true) === "ready" ? null : "claim-store-unavailable")
    : config.reason;
  return <DemoTokensPanel status={faucetStatus(reason)} />;
}
