import { createPinnedDevelopmentRpc } from "../portfolio/development-portfolio.mts";

const reads = new Set(["getGenesisHash", "getAccountInfo", "getBalance", "getBlockHeight", "getEpochInfo",
  "getFeeForMessage", "getFirstAvailableBlock", "getLatestBlockhash", "getMinimumBalanceForRentExemption",
  "getMultipleAccounts", "getSignatureStatuses", "getSignaturesForAddress", "getTokenAccountsByOwner",
  "getTransaction", "isBlockhashValid"]);

export function createDevelopmentTransactionRpc(url: string, canTrade: () => boolean, fetcher = fetch) {
  return createPinnedDevelopmentRpc(url, method => reads.has(method) ||
    ((method === "simulateTransaction" || method === "sendTransaction") && canTrade()), fetcher);
}
