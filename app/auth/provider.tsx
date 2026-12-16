"use client";

import { PrivyProvider } from "@privy-io/react-auth";
import { toSolanaWalletConnectors } from "@privy-io/react-auth/solana";
import { privyConfig } from "./config.mts";
import { getI18n } from "@/lib/i18n/index.mts";

// Let users initiate connection explicitly; do not prompt wallets on page load.
const solanaConnectors = toSolanaWalletConnectors({ shouldAutoConnect: false });

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  // No SDK initialization during an unconfigured CI build. Public login reports it.
  if (!appId) return children;
  return <PrivyProvider appId={appId} clientId={process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID} config={{
    ...privyConfig,
    externalWallets: {
      ...privyConfig.externalWallets,
      solana: { chain: process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "solana:mainnet" : "solana:devnet",
        connectors: solanaConnectors },
    },
    appearance: {
      ...privyConfig.appearance,
      logo: <svg
        className="auth-providerLogo"
        viewBox="0 0 2521.63 470.32"
        role="img"
        aria-label={getI18n().t("brand.name")}
      />,
    },
  }}>
    {children}
  </PrivyProvider>;
}
