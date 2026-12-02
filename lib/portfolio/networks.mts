import type { createSolanaRpc } from "@solana/kit";
import { devnetGenesis } from "../xstocks/devnet.mts";
import { tokenPrograms } from "../xstocks/catalog.mts";

// These identities are fixed server-side; none is selected by a request parameter.
export const walletNetworks = {
  devnet: { cluster: "devnet", rpcUrl: "https://api.devnet.solana.com", genesis: devnetGenesis, usdcMint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", usdcProgram: tokenPrograms[0], usdcDecimals: 6 },
  mainnet: { cluster: "mainnet", rpcUrl: "https://api.mainnet-beta.solana.com", genesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", usdcProgram: tokenPrograms[0], usdcDecimals: 6 },
} as const;
export type WalletNetwork = keyof typeof walletNetworks;
export type WalletNetworkConfig = (typeof walletNetworks)[WalletNetwork];
// Public Mainnet mint reads do not change the active Devnet wallet network.
export const activeWalletNetwork = walletNetworks.devnet;

export async function assertRpcNetwork(
  rpc: Pick<ReturnType<typeof createSolanaRpc>, "getGenesisHash">,
  network: WalletNetworkConfig,
  abortSignal: AbortSignal,
) {
  if (await rpc.getGenesisHash().send({ abortSignal }) !== network.genesis) throw new Error("Wrong cluster");
}
