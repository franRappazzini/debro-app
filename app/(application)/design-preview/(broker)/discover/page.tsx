import { requireIdentity } from "@/lib/auth/server";
import { getI18n } from "@/lib/i18n/index.mts";
import CatalogDiscover from "@/app/design-preview/catalog-discover";
export default async function Discover() {
  await requireIdentity("/design-preview/discover");
  const { t } = getI18n();
  return (
    <main id="main-content" tabIndex={-1} className="broker-main discover-page">
      <h1 className="discover-heading">{t("broker.nav.discover")}</h1>
      <CatalogDiscover />
    </main>
  );
}
