import { getCatalog } from "@/lib/xstocks/server";
import { getI18n } from "@/lib/i18n/index.mts";
import GlobalSearch from "./global-search";
import Icon from "./icons";
export function SearchLoading() {
  const { t } = getI18n();
  return <button className="broker-searchTrigger" disabled aria-label={t("broker.catalog.loading")}><Icon name="search" /><span>{t("broker.search.placeholder")}</span></button>;
}
export default async function CatalogSearch() { return <GlobalSearch catalog={await getCatalog()} />; }
