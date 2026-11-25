import { getI18n } from "@/lib/i18n/index.mts";

export default function AuthStatus() {
  return <main id="main-content" tabIndex={-1} className="auth-status" aria-busy="true">
    <span className="sr-only" role="status">{getI18n().t("auth.resolving")}</span>
    <div className="auth-skeleton" aria-hidden="true"><span className="auth-skeletonBrand" /><div className="auth-skeletonHeading" /><div className="auth-skeletonValue" />{[0, 1, 2].map(row => <div className="auth-skeletonRow" key={row} />)}</div>
  </main>;
}
