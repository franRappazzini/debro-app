import type { Metadata } from "next";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import "@/app/debro-direct/direct.css";

export const metadata: Metadata = {
  title: "DeBro Direct · Devnet preview",
  robots: { index: false, follow: false },
};

export default function DirectLayout({ children }: { children: React.ReactNode }) {
  const { t } = getI18n();
  return <><a className="skip-link" href="#main-content">{t("accessibility.skipToContent")}</a><div className="direct-shell">
    <header className="direct-header">
      <Link href="/" className="direct-brand">{t("brand.name")} <span>Direct</span></Link>
      <nav className="direct-nav" aria-label="DeBro Direct">
        <span className="direct-navItem" aria-current="page">{t("direct.nav.market")}</span>
        <span className="direct-navItem direct-navPlanned" title={t("direct.nav.demoTokensSoon")}>
          {t("direct.nav.demoTokens")} <small>{t("direct.nav.demoTokensSoon")}</small>
        </span>
        <Link href="/" className="direct-navItem">{t("direct.nav.back")}</Link>
      </nav>
    </header>
    {children}
  </div></>;
}
