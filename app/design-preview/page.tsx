import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import AssetExplorer from "./asset-explorer";
import "./preview.css";

export function generateMetadata(): Metadata {
  const { t } = getI18n();
  return {
    title: t("preview.meta.title"),
    description: t("preview.meta.description"),
    robots: { index: false, follow: false },
  };
}

export default function DesignPreview() {
  const { t } = getI18n();
  return (
    <div className="preview-shell">
      <header className="preview-header">
        <div className="preview-headerInner">
          <Link href="/" className="preview-brand">
            <Image src="/brand/debro-logo.svg" alt={t("brand.name")} width={2522} height={470} unoptimized className="preview-logo" />
          </Link>
          <nav aria-label={t("preview.nav.label")} className="preview-navigation">
            <a href="#assets" aria-current="page" className="preview-navActive">{t("preview.nav.discover")}</a>
            <button disabled title={t("preview.nav.unavailable")}>{t("preview.nav.watchlist")}</button>
            <button disabled title={t("preview.nav.unavailable")}>{t("preview.nav.portfolio")}</button>
          </nav>
          <div className="preview-headerActions">
            <span className="preview-previewBadge">{t("preview.badge")}</span>
            <Link href="/" className="preview-exit">{t("preview.exit")}<span aria-hidden="true">↗</span></Link>
          </div>
        </div>
      </header>

      <div className="preview-demoBanner">
        <div className="preview-bannerInner">
          <span className="preview-demoLabel"><span className="preview-demoDot" aria-hidden="true" />{t("preview.demo.label")}</span>
          <p>{t("preview.demo.description")}</p>
        </div>
      </div>

      <main id="main-content" tabIndex={-1} className="preview-main">
        <div className="preview-pageHeading">
          <div>
            <p className="preview-eyebrow">{t("preview.eyebrow")}</p>
            <h1>{t("preview.title")}</h1>
            <p className="preview-subtitle">{t("preview.description")}</p>
          </div>
          <span className="preview-readOnly"><svg aria-hidden="true" viewBox="0 0 20 20"><rect x="4.5" y="8.5" width="11" height="8" rx="1" /><path d="M7 8.5V6a3 3 0 0 1 6 0v2.5" /></svg>{t("preview.readOnly")}</span>
        </div>
        <AssetExplorer />
        <aside className="preview-previewNote">
          <span className="preview-infoIcon" aria-hidden="true">i</span>
          <div><h2>{t("preview.note.title")}</h2><p>{t("preview.note.description")}</p></div>
        </aside>
      </main>
      <footer className="preview-footer">
        <p>{t("preview.footer")}</p>
        <p>{t("preview.footer.phase")}</p>
      </footer>
    </div>
  );
}
