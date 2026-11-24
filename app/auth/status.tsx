import { getI18n } from "@/lib/i18n/index.mts";

export default function AuthStatus() {
  return <main id="main-content" tabIndex={-1} className="auth-status" aria-busy="true">
    <p role="status">{getI18n().t("auth.resolving")}</p>
  </main>;
}
