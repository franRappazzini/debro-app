import { isAddress } from "@solana/kit";
import { cgGet } from "../market-data/coingecko/client.mts";
import { object } from "../xstocks/catalog.mts";

/**
 * Bounded CoinGecko wallet P&L read. The provider aggregates every Solana
 * token traded by the wallet, so this module never treats its wallet-wide
 * totals as xStock totals; callers filter exact verified mints.
 *
 * The endpoint exposes no observation timestamp: `retrievedAt` is when this
 * process received the complete snapshot, not when the provider indexed it.
 */
export type WalletPnlToken = {
  network: "solana";
  mint: string;
  decimals: number;
  realizedPnlUsd: string;
  unrealizedPnlUsd: string | null;
  averageBuyPriceUsd: string | null;
  averageSellPriceUsd: string | null;
  totalBuyCount: number;
  totalSellCount: number;
  totalBuyTokenAmount: string;
  totalSellTokenAmount: string;
  totalBuyUsd: string;
  totalSellUsd: string;
};

export type WalletPnlSnapshot = { wallet: string; retrievedAt: number; tokens: WalletPnlToken[] };

export const pnlPageSize = 300;
export const pnlMaxPages = 5;
const maxDecimalLength = 80;
const signedDecimal = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u;

function decimal(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length > maxDecimalLength || !signedDecimal.test(value)) throw new Error(`invalid-pnl-${field}`);
  return value;
}
function unsignedDecimal(value: unknown, field: string): string {
  const parsed = decimal(value, field);
  if (parsed.startsWith("-")) throw new Error(`invalid-pnl-${field}`);
  return parsed;
}
function count(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`invalid-pnl-${field}`);
  return value as number;
}
function optionalDecimal(value: unknown, field: string): string | null {
  return value == null ? null : decimal(value, field);
}
// An empty wallet returned JSON numbers for its zero totals while populated
// rows use decimal strings. Only the exact zero is accepted as a number.
function walletTotal(value: unknown, field: string): string | null {
  if (value == null) return null;
  return value === 0 ? "0" : decimal(value, field);
}

export function createCoinGeckoWalletPnlReader(get = cgGet, now = Date.now) {
  return async (wallet: string): Promise<WalletPnlSnapshot> => {
    if (!isAddress(wallet)) throw new Error("invalid-wallet");
    const tokens = new Map<string, WalletPnlToken>();
    let expected: number | undefined;
    for (let page = 1; page <= pnlMaxPages; page++) {
      const data = object(await get(`/onchain/wallets/${wallet}/pnl?networks=solana&per_page=${pnlPageSize}&page=${page}`));
      const response = object(data.data);
      const attributes = object(response.attributes);
      if (response.id !== wallet || response.type !== "wallet_pnl" || attributes.wallet_address !== wallet) throw new Error("invalid-pnl-identity");
      const totalTokens = count(attributes.total_tokens, "total");
      if (expected !== undefined && expected !== totalTokens) throw new Error("inconsistent-pnl-pages");
      expected = totalTokens;
      if (totalTokens > pnlPageSize * pnlMaxPages) throw new Error("pnl-truncated");
      walletTotal(attributes.total_realized_pnl_usd, "total-realized");
      walletTotal(attributes.total_unrealized_pnl_usd, "total-unrealized");
      if (!Array.isArray(attributes.networks) || !Array.isArray(attributes.token_stats)) throw new Error("invalid-pnl-response");
      const networks = attributes.networks.map(network => object(network));
      const networkTokens = networks.map(network => {
        if (network.network !== "solana") throw new Error("invalid-pnl-network");
        optionalDecimal(network.realized_pnl_usd, "network-realized");
        optionalDecimal(network.unrealized_pnl_usd, "network-unrealized");
        return count(network.tokens, "network-tokens");
      });
      // A positive population needs exactly one Solana aggregate that accounts
      // for every token; duplicates or a partial count are inconsistent.
      if (totalTokens > 0 && (networks.length !== 1 || networkTokens[0] !== totalTokens)) throw new Error("inconsistent-pnl-network");
      const rows = attributes.token_stats.map(row => object(row));
      if (rows.length !== Math.min(pnlPageSize, totalTokens - tokens.size)) throw new Error("incomplete-pnl-pages");
      for (const row of rows) {
        if (row.network !== "solana" || typeof row.address !== "string" || !isAddress(row.address)) throw new Error("invalid-pnl-token");
        const mint = row.address;
        if (tokens.has(mint)) throw new Error("duplicate-pnl-token");
        const decimals = count(row.decimals, "decimals");
        if (decimals > 255) throw new Error("invalid-pnl-decimals");
        tokens.set(mint, {
          network: "solana", mint, decimals,
          realizedPnlUsd: decimal(row.realized_pnl_usd, "realized"),
          unrealizedPnlUsd: row.unrealized_pnl_usd == null ? null : decimal(row.unrealized_pnl_usd, "unrealized"),
          averageBuyPriceUsd: row.average_buy_price_usd == null ? null : unsignedDecimal(row.average_buy_price_usd, "average-buy"),
          averageSellPriceUsd: row.average_sell_price_usd == null ? null : unsignedDecimal(row.average_sell_price_usd, "average-sell"),
          totalBuyCount: count(row.total_buy_count, "buy-count"),
          totalSellCount: count(row.total_sell_count, "sell-count"),
          totalBuyTokenAmount: unsignedDecimal(row.total_buy_token_amount, "buy-amount"),
          totalSellTokenAmount: unsignedDecimal(row.total_sell_token_amount, "sell-amount"),
          totalBuyUsd: unsignedDecimal(row.total_buy_usd, "buy-usd"),
          totalSellUsd: unsignedDecimal(row.total_sell_usd, "sell-usd"),
        });
      }
      if (tokens.size === totalTokens) return { wallet, retrievedAt: now(), tokens: [...tokens.values()] };
      if (rows.length === 0) throw new Error("incomplete-pnl-pages");
    }
    throw new Error("pnl-truncated");
  };
}
