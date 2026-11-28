import type { Metadata } from "next";
import { getI18n } from "@/lib/i18n/index.mts";
// Self-hosted variable Inter, bundled from the pinned package (no runtime download).
import "@fontsource-variable/inter/wght.css";
import "./globals.css";
import "./auth/auth.css";

export function generateMetadata(): Metadata {
  const { t } = getI18n();
  return {
    title: t("metadata.title"),
    description: t("metadata.description"),
  };
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  const { locale } = getI18n();

  return (
    <html lang={locale} className="h-full antialiased">
      <body className="min-h-full font-sans">
        {children}
      </body>
    </html>
  );
}
