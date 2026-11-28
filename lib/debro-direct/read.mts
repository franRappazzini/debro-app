import "server-only";

import { address } from "@debro-direct/solana-kit";
import {
  DEVNET_PROGRAM_ID,
  DeBroError,
  getMarket,
  listOrders,
  listOpenOrders,
  prepareMakerOnboarding,
} from "@debro-direct/sdk";
import { isDevnetGenesisHash } from "./config.mts";
import { createFaucetRpc } from "./faucet/rpc-transport.mts";
import { readDevnetRpcConfig } from "./rpc-config.mts";
import { formatAtomsDisplay } from "./view.mts";
import type { DirectOrderDTO, DirectSnapshotDTO, DirectTokenDTO } from "./types.mts";

/**
 * Kit 8 RPC creation is confined to this server-only integration boundary. The
 * endpoint comes from the same validated environment variables used by Privy;
 * an absent or invalid URL throws here so every caller fails closed.
 */
export function createDevnetRpc() {
  const config = readDevnetRpcConfig();
  if (!config.ok) {
    throw new Error(`Devnet RPC configuration unavailable: ${config.reason}`);
  }
  return createFaucetRpc(config.endpoints.httpUrl);
}

/** Fail closed if the RPC is not the verified Devnet cluster. */
export async function assertDevnetRpc(
  rpc: ReturnType<typeof createDevnetRpc>, abortSignal?: AbortSignal,
): Promise<string> {
  const genesisHash = await rpc.getGenesisHash().send({ abortSignal });
  if (!isDevnetGenesisHash(genesisHash)) {
    throw new Error(`Refusing non-Devnet RPC: unexpected genesis hash ${genesisHash}`);
  }
  return genesisHash;
}

export function integrationErrorCode(error: unknown): string | null {
  return error instanceof DeBroError ? error.code : null;
}

function toOrderDTO(order: {
  readonly address: string;
  readonly maker: string;
  readonly side: "bid" | "ask";
  readonly price: bigint;
  readonly remainingBaseLots: bigint;
  readonly remainingBaseAtoms: bigint;
  readonly remainingQuoteAtoms: bigint;
  readonly lifecycle: string;
  readonly expiresAt: bigint | null;
}): DirectOrderDTO {
  return {
    address: String(order.address),
    maker: String(order.maker),
    side: order.side,
    price: String(order.price),
    priceDisplay: formatAtomsDisplay(String(order.price)),
    remainingLots: String(order.remainingBaseLots),
    remainingBase: formatAtomsDisplay(String(order.remainingBaseAtoms)),
    remainingQuote: formatAtomsDisplay(String(order.remainingQuoteAtoms)),
    lifecycle: order.lifecycle,
    expiresAt: order.expiresAt === null ? null : String(order.expiresAt),
  };
}

/**
 * Read the deployed Market, classify open orders and, for a supplied wallet,
 * read both demo token balances and identify missing associated token accounts.
 * Returns only plain JSON-safe values.
 */
export async function readDevnetSnapshot(walletAddress?: string): Promise<DirectSnapshotDTO> {
  const rpc = createDevnetRpc();
  const genesisHash = await assertDevnetRpc(rpc);
  const market = await getMarket(rpc);
  const orders = (walletAddress
    ? (await listOrders(rpc, { market })).filter(order => order.isFillable ||
      order.isExpired && order.maker === walletAddress)
    : await listOpenOrders(rpc, { market })).map(toOrderDTO);

  let tokens: readonly DirectTokenDTO[] | null = null;
  let onboarding: DirectSnapshotDTO["onboarding"] = null;
  let lamports: string | undefined;
  if (walletAddress) {
    const maker = address(walletAddress);
    const [result, sol] = await Promise.all([
      prepareMakerOnboarding({ rpc, maker }),
      rpc.getBalance(maker, { commitment: "confirmed" }).send(),
    ]);
    lamports = String(sol.value);
    const statuses = result.tokenAccounts.map((account, index) => ({
      symbol: index === 0 ? "dSTOCK" : "dUSDC",
      mint: String(account.mint),
      associatedTokenAccount: String(account.address),
      exists: account.exists,
      balance: account.balance === null ? null : String(account.balance),
      balanceDisplay: account.balance === null
        ? null
        : formatAtomsDisplay(String(account.balance), 6),
    })) as readonly DirectTokenDTO[];
    tokens = statuses;
    onboarding = {
      complete: result.makerState !== null && statuses.every((account) => account.exists),
      missingTokenAccounts: statuses.filter((account) => !account.exists).length,
      setupInstructionCount: result.instructions.length,
    };
  }

  return {
    network: "devnet",
    genesisHash,
    checkedAt: new Date().toISOString(),
    market: {
      programAddress: String(DEVNET_PROGRAM_ID),
      marketAddress: String(market.address),
      tokenProgram: String(market.tokenProgram),
      baseMint: String(market.baseMint),
      quoteMint: String(market.quoteMint),
      baseLotSize: String(market.baseLotSize),
      priceTick: String(market.priceTick),
      baseDecimals: market.baseDecimals,
      quoteDecimals: market.quoteDecimals,
      version: market.version,
      bump: market.bump,
    },
    orders,
    walletAddress: walletAddress ?? null,
    lamports,
    tokens,
    onboarding,
    error: null,
  };
}
