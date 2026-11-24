import { getI18n } from "@/lib/i18n/index.mts";
export default function TableSkeleton() {
  return <div aria-busy="true" aria-label={getI18n().t("broker.loading")}>{[0,1,2,3,4].map(row => <div className="broker-skeleton broker-skeletonRow" key={row} />)}</div>;
}
