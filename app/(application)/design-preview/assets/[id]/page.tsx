import { requireAssetIfKnown } from "@/app/design-preview/require-asset";
import { requireIdentity } from "@/lib/auth/server";
import AssetContent from "@/app/design-preview/asset-detail";
import { getI18n } from "@/lib/i18n/index.mts";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireAssetIfKnown(id);
  await requireIdentity(`/design-preview/assets/${id}`);
  return { title: `${getI18n().t("broker.meta.title")} | ${getI18n().t("brand.name")}` };
}
export default async function AssetDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireAssetIfKnown(id);
  await requireIdentity(`/design-preview/assets/${id}`);
  return <AssetContent id={id} />;
}
