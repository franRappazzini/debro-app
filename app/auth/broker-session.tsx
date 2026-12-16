"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { QueryClient, QueryClientProvider, QueryCache } from "@tanstack/react-query";
import { catalogOptions, clearPrivateQueries, SessionRejected } from "@/lib/data/queries.mts";
import { portfolioOptions } from "@/lib/data/portfolio.mts";
import { usePrivy } from "@privy-io/react-auth";
import Button from "@/components/ui/Button";
import StateMessage from "@/components/ui/StateMessage";
import { usePathname } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import { loginDestination } from "@/lib/auth/navigation.mts";
import AuthStatus, { AuthCard } from "./status";
import { WalletSession } from "@/app/broker/wallet-session";
import { useDevelopmentMainnetReads } from "./chain";

const AccountContext = createContext<{ logout: () => Promise<void>; busy: boolean; failed: boolean } | null>(null);

export function useBrokerAccount() {
  const account = useContext(AccountContext);
  if (!account) throw new Error("Broker account requires a verified session");
  return account;
}

export default function BrokerSession({ userId, cacheScope, initialExpiresAt, children }: { userId: string; cacheScope: string; initialExpiresAt: number; children: React.ReactNode }) {
  const { ready, authenticated, user, getAccessToken, logout } = usePrivy();
  const pathname = usePathname();
  const [closing, setClosing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [queryClient] = useState(() => new QueryClient({
    queryCache: new QueryCache({ onError: error => { if (error instanceof SessionRejected) { setRevoked(true); window.location.replace(loginDestination(window.location.pathname)); } } }),
    defaultOptions: { queries: { retry: false } },
  }));
  const [expiresAt, setExpiresAt] = useState(initialExpiresAt);
  const currentPath = useRef(pathname);
  const currentExpiry = useRef(expiresAt);
  useEffect(() => { currentPath.current = pathname; }, [pathname]);
  useEffect(() => { currentExpiry.current = expiresAt; }, [expiresAt]);
  const mismatch = ready && (!authenticated || user?.id !== userId);
  const mainnetReads = useDevelopmentMainnetReads();

  useEffect(() => {
    if (mismatch || closing || unavailable || revoked) clearPrivateQueries(queryClient);
  }, [mismatch, closing, unavailable, revoked, queryClient]);
  useEffect(() => () => clearPrivateQueries(queryClient), [queryClient]);
  useEffect(() => {
    if (!ready || mismatch || closing || unavailable || revoked || mainnetReads) return;
    void queryClient.prefetchQuery(catalogOptions);
    if (process.env.NEXT_PUBLIC_DEBRO_CANARY !== "true") void queryClient.prefetchQuery(portfolioOptions);
  }, [ready, mismatch, closing, unavailable, revoked, mainnetReads, queryClient]);

  useEffect(() => {
    if (mismatch) window.location.replace(loginDestination(pathname));
  }, [mismatch, pathname]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      clearPrivateQueries(queryClient);
      setRevoked(true);
      window.location.replace(loginDestination(pathname));
    }, Math.max(0, expiresAt * 1000 - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [expiresAt, pathname, queryClient]);

  useEffect(() => {
    if (!ready || mismatch || closing || revoked) return;
    const controller = new AbortController();
    let checking = false;
    async function check() {
      if (checking) return;
      checking = true;
      try {
        const token = await getAccessToken(); // Official SDK owns persistence and refresh.
        if (!token) throw new Error("Session unavailable");
        const response = await fetch("/api/auth/session", { cache: "no-store", credentials: "same-origin", signal: controller.signal });
        const identity = response.ok ? await response.json() : null;
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403 || (response.ok && (identity?.user?.id !== userId || !Number.isFinite(identity.expiresAt) || identity.expiresAt * 1000 <= Date.now()))) {
          setRevoked(true);
          window.location.replace(loginDestination(currentPath.current));
        } else if (response.ok && response.headers.get("X-DeBro-Session-Scope") !== cacheScope) {
          clearPrivateQueries(queryClient);
          setRevoked(true);
          window.location.reload();
        } else {
          setUnavailable(!response.ok);
          if (response.ok) setExpiresAt(identity.expiresAt);
        }
      } catch {
        if (!controller.signal.aborted) setUnavailable(true);
      } finally {
        checking = false;
      }
    }
    // A page restored from the browser's document cache must reauthorize. Hide
    // the document before it can be cached; reload it on a BFCache restoration.
    const hide = () => { document.documentElement.style.visibility = "hidden"; };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    // Keep the already server-verified document during revalidation. Expiry and
    // any failed check still remove private content; no authority is extended.
    const focus = () => {
      if (currentExpiry.current * 1000 <= Date.now()) {
        setRevoked(true);
        window.location.replace(loginDestination(currentPath.current));
        return;
      }
      void check();
    };
    const visible = () => { if (document.visibilityState === "visible") focus(); };
    const interval = window.setInterval(() => { void check(); }, 60_000);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    void check();
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
    };
  }, [ready, mismatch, closing, revoked, getAccessToken, userId, cacheScope, queryClient]);

  const { t } = getI18n();
  const signOut = async () => {
    clearPrivateQueries(queryClient);
    setClosing(true); // Remove protected content immediately, even if logout fails.
    setFailed(false);
    try {
      await logout();
      window.location.replace("/login"); // Discard the complete router/client state.
    } catch { setFailed(true); }
  };

  if (failed) return <AuthCard heading={t("auth.sessionUnavailableTitle")}>
    <StateMessage kind="error" title={t("auth.logoutError")} />
    <Button size="lg" fullWidth onClick={() => void signOut()}>{t("auth.retry")}</Button>
  </AuthCard>;
  if (mismatch || closing || revoked) return <AuthStatus />;
  if (unavailable) return <AuthCard heading={t("auth.sessionUnavailableTitle")}>
    <StateMessage kind="error" title={t("auth.error")} />
    <Button size="lg" fullWidth onClick={() => window.location.assign(loginDestination(pathname))}>{t("auth.retry")}</Button>
  </AuthCard>;
  const walletLinkKey = user?.linkedAccounts?.flatMap(account => account.type === "wallet" && account.chainType === "solana" ? [account.address] : []).sort().join(",");
  return <AccountContext value={{ logout: signOut, busy: closing, failed }}><QueryClientProvider client={queryClient}><WalletSession key={userId} sessionScope={cacheScope} walletLinkKey={walletLinkKey ?? ""} sessionValid={ready && authenticated && user?.id === userId} expiresAt={expiresAt}>{children}</WalletSession></QueryClientProvider></AccountContext>;
}
