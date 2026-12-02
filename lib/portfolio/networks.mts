import { devnetGenesis } from "../xstocks/devnet.mts";
import { tokenPrograms } from "../xstocks/catalog.mts";

// These identities are fixed server-side; none is selected by a request parameter.
export const walletNetworks = {
  devnet: { cluster: "devnet", rpcUrl: "https://api.devnet.solana.com", genesis: devnetGenesis, usdcMint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", usdcProgram: tokenPrograms[0], usdcDecimals: 6 },
  mainnet: { cluster: "mainnet", genesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", usdcProgram: tokenPrograms[0], usdcDecimals: 6 },
} as const;
export type WalletNetwork = keyof typeof walletNetworks;
export type WalletNetworkConfig = (typeof walletNetworks)[WalletNetwork];
// Mainnet configuration is identity metadata only, not authorization to read user wallets.
export const activeWalletNetwork = walletNetworks.devnet;
