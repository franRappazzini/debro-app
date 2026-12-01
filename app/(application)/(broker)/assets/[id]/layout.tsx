import { Suspense } from "react";
import VerifiedLayout from "@/app/broker/verified-layout";
import { requireAssetIfKnown } from "@/app/broker/require-asset";

export default function AssetLayout(props: LayoutProps<"/assets/[id]">) {
  return <Suspense fallback={null}><ResolvedAsset {...props} /></Suspense>;
}
async function ResolvedAsset({ children, params }: LayoutProps<"/assets/[id]">) {
  const { id } = await params;
  await requireAssetIfKnown(id);
  return <VerifiedLayout destination={`/assets/${id}`}>{children}</VerifiedLayout>;
}
