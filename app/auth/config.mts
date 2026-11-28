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
    // Keep login provisioning for users who never open a DeBro Direct page.
    // The wallet adapter independently recovers a delayed/hydration-missing
    // wallet and never creates a duplicate when Privy has already provisioned one.
    solana: { createOnLogin: "users-without-wallets" },
  },
  // RPC clients are added by AuthProvider only when the Devnet env vars are valid.
  solana: {},
  externalWallets: { solana: { chain: "solana:devnet" } },
} satisfies PrivyClientConfig;
