import { getI18n } from "@/lib/i18n/index.mts";
export default function Loading() {
  return <main id="main-content" className="broker-main" aria-busy="true" aria-label={getI18n().t("broker.loading")}><div className="broker-skeleton broker-skeletonTitle" /><div className="broker-skeleton broker-skeletonBalance" />{[0, 1, 2].map(row => <div className="broker-skeleton broker-skeletonRow" key={row} />)}</main>;
}
