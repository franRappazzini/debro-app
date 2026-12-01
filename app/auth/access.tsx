"use client";

import { useEffect, useState } from "react";
import { useLogin, usePrivy } from "@privy-io/react-auth";
import Button from "@/components/ui/Button";
import StateMessage from "@/components/ui/StateMessage";
import { getI18n } from "@/lib/i18n/index.mts";
import AuthStatus, { AuthCard } from "./status";

export default function Access({ destination }: { destination: string }) {
  const { t } = getI18n();
  if (!process.env.NEXT_PUBLIC_PRIVY_APP_ID) {
    return <AuthCard heading={t("auth.unavailableTitle")} description={t("auth.unavailable")} />;
  }
  return <PrivyAccess destination={destination} />;
}

function PrivyAccess({ destination }: { destination: string }) {
  const { ready, authenticated, user, getAccessToken, logout } = usePrivy();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { login } = useLogin({ onError: () => setFailed(true) });
  const { t } = getI18n();

  useEffect(() => {
    if (!ready || !authenticated || !user) return;
    let cancelled = false;
    async function restore() {
      try {
        const token = await getAccessToken();
        if (!token) throw new Error("Session unavailable");
        // Require the SDK's cookie to reach the server too. A bearer-only check
        // could succeed then loop forever when requesting a protected page.
        const response = await fetch("/api/auth/session", { cache: "no-store", credentials: "same-origin" });
        if (!response.ok) throw new Error("Session unavailable");
        const result = await response.json();
        if (result.user?.id !== user?.id) throw new Error("Session changed");
        if (!cancelled) window.location.replace(destination);
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    void restore();
    return () => { cancelled = true; };
  }, [ready, authenticated, user, getAccessToken, destination, attempt]);

  if (!ready || (authenticated && !failed)) return <AuthStatus />;
  return <AuthCard
    heading={t(failed && authenticated ? "auth.sessionUnavailableTitle" : "auth.title")}
    description={failed && authenticated ? undefined : t("auth.description")}
  >
    {failed && <StateMessage kind="error" title={t(authenticated ? "auth.error" : "auth.loginError")} />}
    {authenticated
      ? <div className="auth-actions">
        <Button size="lg" fullWidth onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>{t("auth.retry")}</Button>
        <Button variant="secondary" size="lg" fullWidth onClick={async () => {
          setFailed(false);
          try { await logout(); window.location.replace("/login"); }
          catch { setFailed(true); }
        }}>{t("auth.logout")}</Button>
      </div>
      : <Button size="lg" fullWidth onClick={() => { setFailed(false); login(); }}>{t("auth.continue")}</Button>}
  </AuthCard>;
}
