import type { Metadata } from "next";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import "./not-found.css";

export function generateMetadata(): Metadata {
  return { title: getI18n().t("notFound.title") };
}

export default function NotFound() {
  const { t } = getI18n();
  return (
    <div className="not-found">
      <main id="main-content" className="not-found-content">
        <p className="not-found-number">404</p>
        <h1>{t("notFound.heading")}</h1>
        <p className="not-found-description">
          <span>{t("notFound.description")}</span>
          <span>{t("notFound.return")} <Link href="/design-preview" prefetch={false}>{t("notFound.homepage")}</Link>.</span>
        </p>
      </main>
      <span className="not-found-logo" role="img" aria-label={t("brand.name")} />
    </div>
  );
}
