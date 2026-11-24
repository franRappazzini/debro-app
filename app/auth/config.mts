import type { PrivyClientConfig } from "@privy-io/react-auth";

export const privyConfig = {
  loginMethods: ["email", "google", "wallet"],
  appearance: {
    theme: "light", accentColor: "#141B3D", logo: "/brand/debro-logo.svg",
    walletChainType: "solana-only",
    walletList: [
      "phantom", "solflare", "backpack", "jupiter", "haha_wallet",
      "detected_solana_wallets", "wallet_connect",
    ],
  },
  embeddedWallets: {
    ethereum: { createOnLogin: "off" },
    solana: { createOnLogin: "users-without-wallets" },
  },
  externalWallets: { solana: { chain: "solana:devnet" } },
} satisfies PrivyClientConfig;
