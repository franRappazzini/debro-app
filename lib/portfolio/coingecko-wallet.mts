import { address, isAddress, type createSolanaRpc } from "@solana/kit";
import { cgGet } from "../market-data/coingecko/client.mts";
import { object, type Asset } from "../xstocks/catalog.mts";
import { clockAddress, decimalAmount, rawAtomsToScaledUi, readMintAmountEvidence, readMintClock } from "../xstocks/mint-amounts.mts";
import { walletNetworks } from "./networks.mts";
import type { Portfolio, Position } from "./holdings.mts";

const pageSize = 100;
const maxPages = 100;
const u64max = BigInt("18446744073709551615");
function raw(value: unknown) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/u.test(value) || BigInt(value) > u64max) throw new Error("invalid-wallet-balance");
  return value;
}
function positive(value: unknown) {
  if (typeof value !== "string" || !/^(?:\d+)(?:\.\d+)?$/u.test(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function close(a: number, b: number) { return Math.abs(a - b) <= Math.max(1e-10, Math.abs(a) * 0.00001, Math.abs(b) * 0.00001); }

export function createCoinGeckoWalletReader(rpc: ReturnType<typeof createSolanaRpc>, assets: readonly Asset[], get = cgGet) {
  const byMint = new Map(assets.filter(a => a.verification === "verified" && a.mint).map(a => [a.mint!, a]));
  return async (wallet: string): Promise<Portfolio> => {
    if (!isAddress(wallet)) throw new Error("invalid-wallet");
    const entries: Record<string, unknown>[] = [];
    let expected: number | undefined;
    let indexedAt: number | null | undefined;
    let fetchedAt = 0;
    for (let page = 1; page <= maxPages; page++) {
      const response = object(object(await get(`/onchain/wallets/${wallet}/balances?networks=solana&per_page=${pageSize}&page=${page}`)).data);
      fetchedAt = Date.now();
      const attributes = object(response.attributes);
      if (attributes.wallet_address !== wallet || !Number.isSafeInteger(attributes.total_holdings) || Number(attributes.total_holdings) < 0 || !Array.isArray(attributes.balances) || attributes.balances.length > pageSize) throw new Error("invalid-wallet-response");
      if (expected !== undefined && expected !== attributes.total_holdings) throw new Error("inconsistent-wallet-pages");
      expected = Number(attributes.total_holdings);
      if (!Array.isArray(attributes.networks)) throw new Error("invalid-wallet-networks");
      const networks = attributes.networks.map(object).filter(network => network.network === "solana");
      if (networks.length > 1 || (expected > 0 && networks.length !== 1)) throw new Error("invalid-wallet-networks");
      let observed: number | null = null;
      if (networks.length) {
        const timestamp = networks[0].last_updated_at;
        if (typeof timestamp !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(timestamp)) throw new Error("invalid-wallet-timestamp");
        observed = Date.parse(timestamp);
        if (!Number.isFinite(observed) || observed > Date.now() + 5_000) throw new Error("invalid-wallet-timestamp");
      }
      indexedAt = indexedAt === undefined ? observed : indexedAt === null || observed === null ? null : Math.min(indexedAt, observed);
      entries.push(...attributes.balances.map(object));
      if (entries.length === expected) break;
      if (entries.length > expected || attributes.balances.length === 0 || page === maxPages) throw new Error("incomplete-wallet-pages");
    }
    let sol = "0", usdc = "0", hasSol = false;
    const held: { asset: Asset; entry: Record<string, unknown>; raw: string }[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (entry.network !== "solana" || typeof entry.address !== "string") throw new Error("invalid-wallet-network");
      const key = `${entry.token_type}:${entry.address}`;
      if (seen.has(key)) throw new Error("duplicate-wallet-token");
      seen.add(key);
      if (entry.token_type === "native") { if (entry.decimals !== 9 || hasSol) throw new Error("invalid-sol"); hasSol = true; sol = raw(entry.balance_raw); continue; }
      if (entry.address === walletNetworks.mainnet.usdcMint) {
        if (entry.token_type !== "spl" || entry.decimals !== 6) throw new Error("invalid-usdc"); usdc = raw(entry.balance_raw); continue;
      }
      const asset = byMint.get(entry.address);
      if (!asset) continue;
      if (entry.token_type !== "spl" || entry.decimals !== asset.decimals) throw new Error("invalid-xstock");
      const amount = raw(entry.balance_raw);
      if (amount !== "0") held.push({ asset, entry, raw: amount });
    }
    const positions: Position[] = [];
    if (held.length) {
      for (let offset = 0; offset < held.length; offset += 99) {
        const batch = held.slice(offset, offset + 99);
        const response = await rpc.getMultipleAccounts([...batch.map(x => address(x.asset.mint!)), address(clockAddress)], { encoding: "jsonParsed", commitment: "finalized" }).send({ abortSignal: AbortSignal.timeout(6000) });
        if (response.value.length !== batch.length + 1) throw new Error("invalid-mint-response");
        const clock = readMintClock(response.value[batch.length], response.context.slot, Date.now());
        for (let i = 0; i < batch.length; i++) {
          const { asset, entry, raw: amount } = batch[i];
          const evidence = readMintAmountEvidence(response.value[i], { cluster: "mainnet", mint: asset.mint!, decimals: asset.decimals!, tokenProgram: asset.tokenProgram! }, clock);
          const uiAmount = rawAtomsToScaledUi(amount, evidence, Date.now());
          const price = positive(entry.price_usd), value = positive(entry.value_usd), providerBalance = positive(entry.balance);
          const baseAmount = decimalAmount(BigInt(amount), evidence.decimals);
          const quantity = Number(uiAmount);
          const compatible = price !== null && value !== null && providerBalance !== null &&
            (close(providerBalance, quantity) || close(providerBalance, Number(baseAmount))) &&
            close(value, providerBalance * price) && quantity > 0 && Number.isSafeInteger(Number(amount));
          positions.push({ asset, rawAmount: amount, decimals: evidence.decimals, baseAmount, uiAmount, multiplier: evidence.multiplier, scaled: evidence.scaled, accounts: 0, multiplierChangeAt: evidence.nextMultiplierAt, indicativePriceUsd: compatible ? value / quantity : null, indicativeValueUsd: compatible ? value : null });
        }
      }
    }
    return { cluster: "mainnet", walletCount: 1, associatedWallets: [wallet], positions, positionsStatus: "fresh", fetchedAt, indexedAt: indexedAt ?? null, status: "fresh", fundsStatus: "fresh", solLamports: sol, usdcTotalAtoms: usdc, walletBalances: [{ address: wallet, solLamports: sol, usdcTotalAtoms: usdc, usdcAvailableAtoms: usdc }] };
  };
}
