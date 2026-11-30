import Skeleton from "@/components/ui/Skeleton";
import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";

/** Discover loading state: skeleton rows that match the final table geometry. */
export default function DiscoverLoading() {
  const { t } = getI18n();
  return (
    <Surface as="section" padding="md" className="discover-panel" aria-busy="true">
      <div className="discover-loading" role="status" aria-label={t("discover.loading")}>
        <span className="ds-visually-hidden">{t("discover.loading")}</span>
        <div className="discover-loading__toolbar" aria-hidden="true">
          <Skeleton width={190} height={32} radius="pill" />
          <Skeleton width={260} height={40} radius="compact" />
        </div>
        <div className="discover-loading__rows" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <div className="discover-loading__row" key={index}>
              <Skeleton width={32} height={32} radius="compact" />
              <Skeleton width="58%" height={14} />
              <Skeleton width={72} height={14} />
            </div>
          ))}
        </div>
      </div>
    </Surface>
  );
}
