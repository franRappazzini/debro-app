"use client";
import { getI18n } from "@/lib/i18n/index.mts";
export default function Error({ reset }: { reset: () => void }) {
  const { t } = getI18n();
  return <main id="main-content" className="broker-main"><h1>{t("broker.error")}</h1><button className="broker-back" onClick={reset}>{t("broker.retry")}</button></main>;
}
