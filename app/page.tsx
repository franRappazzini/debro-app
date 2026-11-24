import { getI18n } from "@/lib/i18n/index.mts";

export default function Home() {
  const { t } = getI18n();

  return (
    <div className="mx-auto flex min-h-svh w-full max-w-6xl flex-col px-6 sm:px-12">
      <header className="border-b border-foreground/15 py-7 sm:py-9">
        <p className="text-2xl font-semibold tracking-tight">{t("brand.name")}</p>
      </header>
      <main id="main-content" tabIndex={-1} className="flex flex-1 flex-col justify-center py-20 sm:py-28">
        <p className="mb-6 text-sm font-medium tracking-wide text-muted">
          {t("home.eyebrow")}
        </p>
        <h1 className="max-w-3xl text-5xl font-semibold leading-tight tracking-tight sm:text-7xl">
          {t("home.title")}
        </h1>
        <p className="mt-7 max-w-xl text-lg leading-relaxed text-muted sm:text-xl">
          {t("home.description")}
        </p>
        <div className="mt-12 border-l-2 border-foreground pl-5">
          <p className="font-semibold">{t("home.status")}</p>
          <p className="mt-2 max-w-lg text-sm leading-relaxed text-muted">
            {t("home.availability")}
          </p>
        </div>
      </main>
      <footer className="border-t border-foreground/15 py-6 text-sm leading-relaxed text-muted">
        {t("home.footer")}
      </footer>
    </div>
  );
}
