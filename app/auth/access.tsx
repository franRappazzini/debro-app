"use client";

import { useEffect, useState } from "react";
import { useLogin, usePrivy } from "@privy-io/react-auth";
import { loginDestination } from "@/lib/auth/navigation.mts";
import { getI18n } from "@/lib/i18n/index.mts";
import AuthStatus from "./status";

export default function Access({ destination }: { destination: string }) {
  if (!process.env.NEXT_PUBLIC_PRIVY_APP_ID) return <AuthCard unavailable />;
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
  return <AuthCard>
    {failed && <p role="alert">{t(authenticated ? "auth.error" : "auth.loginError")}</p>}
    {authenticated
      ? <><button onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>{t("auth.retry")}</button>
        <button className="auth-secondary" onClick={async () => {
          setFailed(false);
          try { await logout(); window.location.replace(loginDestination(destination)); }
          catch { setFailed(true); }
        }}>{t("auth.logout")}</button></>
      : <button onClick={() => { setFailed(false); login(); }}>{t("auth.continue")}</button>}
  </AuthCard>;
}

function AuthCard({ children, unavailable = false }: { children?: React.ReactNode; unavailable?: boolean }) {
  const { t } = getI18n();
  return <main id="main-content" tabIndex={-1} className="auth-page">
    <section className="auth-card" aria-labelledby="auth-title">
      {/* The original approved mark, without changing its geometry. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/debro-logo.svg" alt={t("brand.name")} className="auth-brand" />
      <p className="auth-eyebrow">{t("auth.eyebrow")}</p>
      <h1 id="auth-title">{t("auth.title")}</h1>
      <p className="auth-description">{t(unavailable ? "auth.unavailable" : "auth.description")}</p>
      {children}
      <p className="auth-note">{t("auth.demo")}</p>
    </section>
  </main>;
}
