import { Suspense } from "react";
import { connection } from "next/server";
import { getI18n } from "@/lib/i18n/index.mts";
import { readFaucetConfig } from "@/lib/debro-direct/faucet/server-config.mts";
import { checkFaucetDatabaseHealth } from "@/lib/debro-direct/faucet/database-health.mts";
import { faucetStatus } from "@/lib/debro-direct/faucet/status.mts";
import DemoTokensPanel from "@/app/debro-direct/demo-tokens/demo-tokens-panel";

export const metadata = { robots: { index: false, follow: false } };

export default function DemoTokensPage() {
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="direct-shellMain">
    <section className="direct-hero">
      <p className="direct-eyebrow">{t("direct.eyebrow")}</p>
      <h1>{t("direct.faucet.title")}</h1>
      <p className="direct-intro">{t("direct.faucet.intro")}</p>
      <span className="direct-badge">{t("direct.environment")}</span>
    </section>
    <Suspense fallback={<p className="direct-status">{t("direct.loading")}</p>}>
      <FaucetSection />
    </Suspense>
    <p className="direct-footer">{t("direct.faucet.notice")}</p>
    <p className="direct-footer">{t("direct.faucet.sol")}</p>
  </main>;
}

async function FaucetSection() {
  await connection();
  const config = readFaucetConfig();
  const reason = config.ok
    ? (await checkFaucetDatabaseHealth(true) === "ready" ? null : "claim-store-unavailable")
    : config.reason;
  return <DemoTokensPanel status={faucetStatus(reason)} />;
}
