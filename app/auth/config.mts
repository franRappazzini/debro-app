import type { PrivyClientConfig } from "@privy-io/react-auth";

export const privyConfig = {
  loginMethods: ["email", "google"],
  appearance: { theme: "light", accentColor: "#141B3D", logo: "/brand/debro-logo.svg", walletChainType: "solana-only" },
  embeddedWallets: {
    ethereum: { createOnLogin: "off" },
    solana: { createOnLogin: "users-without-wallets" },
  },
  externalWallets: { solana: { chain: "solana:devnet" } },
} satisfies PrivyClientConfig;
