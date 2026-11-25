import type { Metadata } from "next";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import DirectNav from "@/app/debro-direct/direct-nav";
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
      <DirectNav />
    </header>
    {children}
  </div></>;
}
