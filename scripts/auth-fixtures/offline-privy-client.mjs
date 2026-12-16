// Only aliased into the isolated browser fixture build.
const user = { id: "did:privy:offline", linkedAccounts: [] };
const getAccessToken = async () => "offline-fixture";
const noop = async () => {};

export function PrivyProvider({ children }) { return children; }
export function toSolanaWalletConnectors() { return []; }
export function usePrivy() {
  const address = typeof window === "undefined" ? undefined : window.investmentFixture?.wallet;
  return { ready: true, authenticated: true, getAccessToken, logout: noop, user: address ? {
    ...user, linkedAccounts: [{ type: "wallet", chainType: "solana", walletClientType: "privy", address }],
  } : user };
}
export function useLogin() { return { login: noop }; }
export function useModalStatus() { return { isOpen: false }; }
export function useFundWallet() { return { fundWallet: noop }; }

export function useWallets() {
  const address = typeof window === "undefined" ? undefined : window.investmentFixture?.wallet;
  const chains = ["solana:mainnet"];
  const feature = "solana:signTransaction";
  return { ready: true, wallets: address ? [{ address, standardWallet: {
    chains, accounts: [{ address, chains, features: [feature] }],
    features: { [feature]: { supportedTransactionVersions: [0], signTransaction: noop } },
  } }] : [] };
}

export function useSignTransaction() {
  return { async signTransaction({ transaction, wallet, chain, options }) {
    const fixture = window.investmentFixture;
    const packet = btoa(String.fromCharCode(...transaction));
    fixture.sdkCalls.push({ packet, address: wallet.address, chain, showWalletUIs: options?.uiOptions?.showWalletUIs });
    if (fixture.sdkMode === "rejected") throw new Error("fixture SDK error");
    if (fixture.sdkMode === "cancelled") throw new Error("User exited the modal before submitting the transaction");
    if (fixture.sdkMode === "hang") return new Promise(resolve => {
      fixture.completeSigning = () => resolve({ signedTransaction: Uint8Array.from(atob(fixture.signed), char => char.charCodeAt(0)) });
    });
    if (fixture.sdkMode !== "success" || packet !== fixture.transaction) throw new Error("unexpected signing request");
    return { signedTransaction: Uint8Array.from(atob(fixture.signed), char => char.charCodeAt(0)) };
  } };
}

export function useTransfer() {
  return { transfer: async () => { throw new Error("Transfer disabled in the offline fixture"); } };
}

export function useWalletActions() {
  const disabled = async () => { throw new Error("Wallet actions disabled in the offline fixture"); };
  return { getAction: disabled, listActions: disabled };
}
