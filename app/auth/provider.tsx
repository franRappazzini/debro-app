"use client";

import { PrivyProvider } from "@privy-io/react-auth";
import { privyConfig } from "./config.mts";
import { getI18n } from "@/lib/i18n/index.mts";

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  // No SDK initialization during an unconfigured CI build. Public login reports it.
  if (!appId) return children;
  return <PrivyProvider appId={appId} clientId={process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID} config={{
    ...privyConfig,
    appearance: {
      ...privyConfig.appearance,
      // The approved white mark needs a navy surface. Privy owns image sizing.
      // eslint-disable-next-line @next/next/no-img-element
      logo: <img src="/brand/debro-logo.svg" alt={getI18n().t("brand.name")} className="auth-providerLogo" />,
    },
  }}>
    {children}
  </PrivyProvider>;
}
