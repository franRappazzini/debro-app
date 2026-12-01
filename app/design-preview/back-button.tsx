"use client";
import { useRouter } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import { usePreviousPreviewRoute } from "./navigation-history";
import Icon from "./icons";
export default function BackButton({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const previousRoute = usePreviousPreviewRoute();
  return <button className="broker-backLink" aria-label={getI18n().t("broker.back")} onClick={() => {
    const previous = previousRoute();
    if (previous?.startsWith("/design-preview")) router.back();
    else router.push("/design-preview/discover");
  }}><Icon name="back" />{!compact && <span>{getI18n().t("broker.back")}</span>}</button>;
}
