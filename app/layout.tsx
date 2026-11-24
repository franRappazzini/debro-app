import type { Metadata } from "next";
import { getI18n } from "@/lib/i18n/index.mts";
import "./globals.css";
import "./auth/auth.css";
import AuthProvider from "./auth/provider";

export function generateMetadata(): Metadata {
  const { t } = getI18n();
  return {
    title: t("metadata.title"),
    description: t("metadata.description"),
  };
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  const { t, locale } = getI18n();

  return (
    <html lang={locale} className="h-full antialiased">
      <body className="min-h-full font-sans">
        <a className="skip-link" href="#main-content">
          {t("accessibility.skipToContent")}
        </a>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
