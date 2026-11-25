import { getI18n } from "@/lib/i18n/index.mts";

export function ContentSkeleton({ kind = "home", heading = true }: { kind?: "home" | "discover" | "portfolio" | "asset"; heading?: boolean }) {
  return <div aria-busy="true" role="status" aria-label={getI18n().t("broker.loading")}>
    <span className="sr-only">{getI18n().t("broker.loading")}</span>
    <div aria-hidden="true">
      {kind === "asset" ? <>
        <div className="broker-utilityRow"><div className="broker-skeleton broker-skeletonUtility" /><div className="broker-skeleton broker-skeletonUtility" /></div>
        <div className="broker-skeleton broker-skeletonMetadata" />
        <div className="broker-skeletonAssetHeading"><div className="broker-skeleton broker-skeletonIdentity" /><div className="broker-skeleton broker-skeletonPrice" /></div>
        <div className="broker-detailGrid"><div className="broker-skeleton broker-chartFrame" /><div>{Array.from({ length: 7 }, (_, row) => <div className="broker-skeleton broker-skeletonRow" key={row} />)}</div></div>
      </> : <>
        {heading && <div className="broker-skeleton broker-skeletonTitle" />}
        {kind === "discover" ? <><div className="broker-skeleton broker-skeletonMetadata" /><div className="broker-skeletonToolbar"><div className="broker-skeleton broker-skeletonFilters" /><div className="broker-skeleton broker-skeletonSearch" /></div></> : <div className="broker-skeleton broker-skeletonBalance" />}
        {Array.from({ length: kind === "discover" ? 5 : kind === "portfolio" ? 4 : 3 }, (_, row) => <div className="broker-skeleton broker-skeletonRow" key={row} />)}
      </>}
    </div>
  </div>;
}

export default function PageSkeleton({ kind = "home" }: { kind?: "home" | "discover" | "portfolio" | "asset" }) {
  return <main id="main-content" tabIndex={-1} className={`broker-main${kind === "home" ? " broker-loadingHome" : ""}`}><ContentSkeleton kind={kind} /></main>;
}
