import { createSolanaRpc, getBase58Decoder } from "@solana/kit";
import { verifiedCatalog } from "../../lib/market-data/verified-catalog.mts";
import { walletNetworks } from "../../lib/portfolio/networks.mts";
import { tokenPrograms } from "../../lib/xstocks/catalog.mts";
import type { MarketObservation } from "../../lib/market-data/observation-cache.mts";
import type { JupiterPrice } from "../../lib/market-data/jupiter/records.mts";

const address = (seed: number) => getBase58Decoder().decode(Uint8Array.from({ length: 32 }, () => seed));
export const portfolioFixtureWallets = [address(21), address(22)];
export const portfolioFixtureAssets = ["aaplx", "tslax"].map(id => verifiedCatalog.find(asset => asset.assetId === id)!);
const net = walletNetworks.mainnet;
const [spl, token2022] = tokenPrograms;

function account(seed: number, owner: string, mint: string, program: string, decimals: number, amount: string) {
  return { pubkey: address(seed), account: { owner: program, executable: false, data: {
    program: program === spl ? "spl-token" : "spl-token-2022", space: 165, parsed: { type: "account", info: {
      owner, mint, state: "initialized", tokenAmount: { amount, decimals },
    } },
  } } };
}

export function portfolioFixtureBasis(observation: MarketObservation<JupiterPrice>) {
  const { identity, blockId } = observation.value;
  return blockId === null ? null : {
    identity, blockId, kind: "raw" as const,
    observedAt: observation.retrievedAt - 1_000, validUntil: observation.retrievedAt + 30_000,
  };
}

export function createPortfolioFixtureRpc() {
  const calls: { method: string; params: unknown[] }[] = [];
  const state = {
    genesis: net.genesis as string, slot: BigInt(120), depositAtoms: "0", multiplier: 1.5, nextMultiplier: 2.5,
    activatesAt: Math.floor(Date.now() / 1000) + 10, laggingTokenProgram: false,
    beforeBalance: (() => Promise.resolve()) as (wallet: string, signal?: AbortSignal) => Promise<void>,
  };
  const [walletA] = portfolioFixtureWallets;
  const [apple, tesla] = portfolioFixtureAssets;
  const rpc = new Proxy(createSolanaRpc("https://rpc.invalid"), {
    get(_target, method) {
      return (...params: unknown[]) => ({ send: async ({ abortSignal }: { abortSignal?: AbortSignal } = {}) => {
        abortSignal?.throwIfAborted();
        calls.push({ method: String(method), params });
        if (method === "getGenesisHash") return state.genesis;
        if (method === "getBalance") {
          const wallet = String(params[0]);
          await state.beforeBalance(wallet, abortSignal);
          abortSignal?.throwIfAborted();
          return { context: { slot: state.slot }, value: wallet === walletA ? BigInt("9007199254740993") : BigInt(24) };
        }
        if (method === "getAccountInfo") return { context: { slot: state.slot }, value: {
          owner: spl, executable: false, data: { program: "spl-token", space: 82,
            parsed: { type: "mint", info: { decimals: net.usdcDecimals, isInitialized: true } } },
        } };
        if (method === "getTokenAccountsByOwner") {
          const wallet = String(params[0]);
          const filter = params[1] as { programId?: string; mint?: string };
          const program = filter.programId ?? (filter.mint === net.usdcMint ? spl : token2022);
          const rows = program === spl ? [account(35, wallet, net.usdcMint, spl, net.usdcDecimals, "1234567")] : wallet === walletA ? [
            account(31, wallet, apple.mint, token2022, apple.decimals, "100000000"),
            account(32, wallet, apple.mint, token2022, apple.decimals, "50000000"),
            account(33, wallet, apple.mint, token2022, apple.decimals, state.depositAtoms),
            account(36, wallet, tesla.mint, token2022, tesla.decimals, "100000000"),
          ] : [account(34, wallet, apple.mint, token2022, apple.decimals, "80000000")];
          return { context: { slot: program === token2022 && state.laggingTokenProgram ? state.slot - BigInt(1) : state.slot },
            value: filter.mint ? rows.filter(row => row.account.data.parsed.info.mint === filter.mint) : rows };
        }
        if (method === "getMultipleAccounts") {
          const assets = (params[0] as string[]).slice(0, -1).map(mint => portfolioFixtureAssets.find(item => item.mint === mint)!);
          const mints = assets.map(asset => ({
            owner: asset.tokenProgram, executable: false, data: { program: "spl-token-2022", space: 300,
              parsed: { type: "mint", info: { decimals: asset.decimals, isInitialized: true,
                extensions: [{ extension: "scaledUiAmountConfig", state: { multiplier: state.multiplier,
                  newMultiplier: state.nextMultiplier, newMultiplierEffectiveTimestamp: state.activatesAt } }],
              } },
            },
          }));
          return { context: { slot: state.slot }, value: [...mints, { owner: "Sysvar1111111111111111111111111111111111111",
            executable: false, data: { parsed: { type: "clock", info: { slot: state.slot, unixTimestamp: Math.floor(Date.now() / 1000) } } } }] };
        }
        throw new Error("Unexpected fixture RPC method");
      } });
    },
  });
  return { rpc, state, calls };
}
