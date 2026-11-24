"use client";
import { useRouter } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import { usePreviousPreviewRoute } from "./navigation-history";
export default function BackButton() {
  const router = useRouter();
  const previousRoute = usePreviousPreviewRoute();
  return <button className="broker-back" onClick={() => {
    const previous = previousRoute();
    if (previous?.startsWith("/design-preview")) router.back();
    else router.push("/design-preview");
  }}><span aria-hidden="true">← </span>{getI18n().t("broker.back")}</button>;
}
