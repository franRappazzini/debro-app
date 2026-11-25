import { Suspense } from "react";
import { requireIdentity } from "@/lib/auth/server";
import PageSkeleton from "../../page-skeleton";
import AssetContent from "../../asset-detail";
import { getI18n } from "@/lib/i18n/index.mts";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireIdentity(`/design-preview/assets/${id}`);
  return { title: `${getI18n().t("broker.meta.title")} | ${getI18n().t("brand.name")}` };
}
export default function AssetDetail(props: { params: Promise<{ id: string }> }) {
  return <Suspense fallback={<PageSkeleton kind="asset" />}><ProtectedAssetDetail {...props} /></Suspense>;
}
async function ProtectedAssetDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireIdentity(`/design-preview/assets/${id}`);
  return <AssetContent id={id} />;
}
