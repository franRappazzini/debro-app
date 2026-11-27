import { Suspense } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { requireIdentity } from "@/lib/auth/server";
import { readDevnetSnapshot } from "@/lib/debro-direct/read.mts";
import { demoMarketPath } from "@/app/design-preview/demo-market.mts";
import BackButton from "@/app/design-preview/back-button";
import DirectWalletPanel from "@/app/debro-direct/direct-wallet-panel";
import "@/app/debro-direct/direct.css";

export const metadata = { title: getI18n().t("demo.name") };

export default async function DemoMarketPage() {
  await requireIdentity(demoMarketPath);
  return <main id="main-content" tabIndex={-1} className="broker-main broker-detail direct-marketPage">
    <BackButton />
    <Suspense fallback={<DirectWalletPanel initial={null} loading />}>
      <Market />
    </Suspense>
    <p className="direct-footer">{getI18n().t("direct.notice")}</p>
  </main>;
}

async function Market() {
  await requireIdentity(demoMarketPath);
  const snapshot = await readDevnetSnapshot().catch(() => null);
  return <DirectWalletPanel initial={snapshot} />;
}
