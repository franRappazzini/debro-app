import { requireAssetIfKnown } from "@/app/broker/require-asset";
import { requireIdentity } from "@/lib/auth/server";
import AssetContent from "@/app/broker/asset-detail";
import { getI18n } from "@/lib/i18n/index.mts";
import { Suspense } from "react";
import { getReferenceCostProvider } from "@/lib/market-data/reference-cost-provider";
import AuthStatus from "@/app/auth/status";
import { developmentTradingMode } from "@/lib/transactions/mainnet-trading-runtime";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireAssetIfKnown(id);
  await requireIdentity(`/assets/${id}`);
  return { title: `${getI18n().t("broker.meta.title")} | ${getI18n().t("brand.name")}` };
}
export default function AssetDetail(props: { params: Promise<{ id: string }> }) {
  return <Suspense fallback={<AuthStatus />}><AssetEntry {...props} /></Suspense>;
}
async function AssetEntry({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireAssetIfKnown(id);
  await requireIdentity(`/assets/${id}`);
  return <AssetContent id={id} referenceCostProvider={await getReferenceCostProvider()}
    developmentTrading={developmentTradingMode() === "intake"} />;
}
