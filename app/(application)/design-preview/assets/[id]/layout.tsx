import { Suspense } from "react";
import VerifiedLayout from "@/app/design-preview/verified-layout";
import { requireAssetIfKnown } from "@/app/design-preview/require-asset";

export default function AssetLayout(props: LayoutProps<"/design-preview/assets/[id]">) {
  return <Suspense fallback={null}><ResolvedAsset {...props} /></Suspense>;
}
async function ResolvedAsset({ children, params }: LayoutProps<"/design-preview/assets/[id]">) {
  await requireAssetIfKnown((await params).id);
  return <VerifiedLayout>{children}</VerifiedLayout>;
}
