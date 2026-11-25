"use client";

import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import { PrivyProvider } from "@privy-io/react-auth";
import { toSolanaWalletConnectors } from "@privy-io/react-auth/solana";
import { DIRECT_DEVNET_CHAIN } from "@/lib/debro-direct/config.mts";
import { readDevnetRpcConfig } from "@/lib/debro-direct/rpc-config.mts";
import { privyConfig } from "./config.mts";
import { getI18n } from "@/lib/i18n/index.mts";

// Let users initiate connection explicitly; do not prompt wallets on page load.
const solanaConnectors = toSolanaWalletConnectors({ shouldAutoConnect: false });

/**
 * Privy's official Solana RPC hook contract. Kit 5 factories are used from the
 * app root; Privy resolves the same Kit 5 peer. No endpoint is hardcoded, and
 * an incomplete configuration is omitted rather than passed as an invalid
 * client (which used to crash the page during signing).
 */
function buildDevnetRpcs() {
  const config = readDevnetRpcConfig();
  if (!config.ok) return undefined;
  return {
    [DIRECT_DEVNET_CHAIN]: {
      rpc: createSolanaRpc(config.endpoints.httpUrl),
      rpcSubscriptions: createSolanaRpcSubscriptions(config.endpoints.websocketUrl),
    },
  };
}

const devnetRpcs = buildDevnetRpcs();

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  // No SDK initialization during an unconfigured CI build. Public login reports it.
  if (!appId) return children;
  return <PrivyProvider appId={appId} clientId={process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID} config={{
    ...privyConfig,
    solana: {
      ...privyConfig.solana,
      ...(devnetRpcs ? { rpcs: devnetRpcs } : {}),
    },
    externalWallets: {
      ...privyConfig.externalWallets,
      solana: { ...privyConfig.externalWallets.solana, connectors: solanaConnectors },
    },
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
