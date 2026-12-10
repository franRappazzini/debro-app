import assert from "node:assert/strict";
import test from "node:test";
import { getAddressDecoder } from "@solana/kit";
import { createCoinGeckoWalletPnlReader, pnlMaxPages, pnlPageSize, type WalletPnlToken } from "../lib/portfolio/coingecko-pnl.mts";

const wallet = "11111111111111111111111111111111";
const aaplx = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const network = { network: "solana", realized_pnl_usd: "1.5", unrealized_pnl_usd: "-0.25", tokens: 2 };
// Unique valid addresses for full pages, encoded from fixed 32-byte values.
const decoder = getAddressDecoder();
const fillerMint = (index: number) => decoder.decode(Uint8Array.from({ length: 32 }, (_, byte) =>
  byte === 31 ? index % 256 : byte === 30 ? Math.floor(index / 256) : 0));

function row(overrides: Record<string, unknown> = {}) {
  return { network: "solana", address: aaplx, name: "Apple xStock", symbol: "AAPLx", decimals: 8,
    realized_pnl_usd: "-0.000635851583586926373261002720277",
    unrealized_pnl_usd: "-0.013728565653060875626738997288978",
    average_buy_price_usd: "350.290848691408959664012599528",
    average_sell_price_usd: "350.216698113857231485433473972",
    total_buy_count: 3, total_sell_count: 3,
    total_buy_token_amount: "0.011429", total_sell_token_amount: "0.00857514",
    total_buy_usd: "4.003474109694113", total_sell_usd: "3.0031572166640617", ...overrides };
}

function response(tokens: unknown[], { total = tokens.length, networkRows = total ? [{ ...network, tokens: total }] : [],
  address = wallet, id = wallet, type = "wallet_pnl", realized = "0", unrealized = "0" }: {
  total?: number; networkRows?: unknown[]; address?: string; id?: string; type?: string; realized?: unknown; unrealized?: unknown;
} = {}) {
  return { data: { id, type, attributes: { wallet_address: address,
    total_realized_pnl_usd: realized, total_unrealized_pnl_usd: unrealized,
    total_tokens: total, networks: networkRows, token_stats: tokens } } };
}

function reader(pages: unknown[], now = () => 1234) {
  const paths: string[] = [];
  const get = async (path: string) => {
    paths.push(path);
    const page = Number(new URL(`https://fixture${path}`).searchParams.get("page"));
    const value = pages[page - 1];
    if (value === undefined) throw new Error("unexpected page");
    return typeof value === "function" ? (value as () => unknown)() : value;
  };
  return { read: createCoinGeckoWalletPnlReader(get, now), paths };
}

test("reads a complete snapshot and preserves exact signed decimals, null and zero", async () => {
  const { read, paths } = reader([response([row(), row({ address: usdc, symbol: "USDC", decimals: 6, unrealized_pnl_usd: null })])]);
  const snapshot = await read(wallet);
  assert.equal(snapshot.wallet, wallet);
  assert.equal(snapshot.retrievedAt, 1234);
  assert.match(paths[0], new RegExp(`/onchain/wallets/${wallet}/pnl\\?networks=solana&per_page=${pnlPageSize}&page=1`, "u"));
  assert.equal(snapshot.tokens[0].mint, aaplx);
  assert.equal(snapshot.tokens[0].realizedPnlUsd, "-0.000635851583586926373261002720277");
  assert.equal(snapshot.tokens[0].averageBuyPriceUsd, "350.290848691408959664012599528");
  assert.equal(snapshot.tokens[1].unrealizedPnlUsd, null);
});

test("accepts the provider's numeric zero totals for an observed empty wallet", async () => {
  const { read } = reader([response([], { realized: 0, unrealized: 0 })]);
  assert.deepEqual(await read(wallet), { wallet, retrievedAt: 1234, tokens: [] });
});

test("reads every page and rejects inconsistent totals", async () => {
  const first = Array.from({ length: pnlPageSize }, (_, index) => row({ address: fillerMint(index) }));
  const pages = [response(first, { total: pnlPageSize + 1 }), response([row({ address: usdc, decimals: 6 })], { total: pnlPageSize + 1 })];
  const { read, paths } = reader(pages);
  const snapshot = await read(wallet);
  assert.equal(snapshot.tokens.length, pnlPageSize + 1);
  assert.equal(paths.length, 2);
  const inconsistent = [response(first, { total: pnlPageSize + 1 }), response([row({ address: usdc, decimals: 6 })], { total: pnlPageSize + 2 })];
  await assert.rejects(reader(inconsistent).read(wallet), /inconsistent-pnl-pages/u);
});

test("requires exactly the documented number of rows on each page", async () => {
  await assert.rejects(reader([response([row()], { total: 2 })]).read(wallet), /incomplete-pnl-pages/u);
});

test("bounds pagination instead of returning a truncated population", async () => {
  const tooMany = pnlPageSize * pnlMaxPages + 1;
  await assert.rejects(reader([response([], { total: tooMany })]).read(wallet), /pnl-truncated/u);
});

test("rejects wallet and network identity mismatches", async () => {
  for (const bad of [
    response([row()], { address: usdc }),
    response([row()], { id: usdc }),
    response([row()], { type: "wallet" }),
    response([row({ network: "eth" })]),
    response([row({ address: "not-an-address" })]),
    response([row()], { networkRows: [{ ...network, network: "eth" }] }),
    response([row()], { networkRows: [] }),
  ]) await assert.rejects(reader([bad]).read(wallet));
  await assert.rejects(reader([response([row()])]).read("not-an-address"), /invalid-wallet/u);
  await assert.rejects(reader([response([row()])]).read(usdc), /invalid-pnl-identity/u);
});

test("rejects malformed decimals, counts and amounts", async () => {
  const invalid = [
    { decimals: 8.5 }, { decimals: -1 }, { decimals: 256 }, { decimals: "8" },
    { realized_pnl_usd: "NaN" }, { realized_pnl_usd: "1e-9" }, { realized_pnl_usd: 0 },
    { unrealized_pnl_usd: "n/a" }, { average_buy_price_usd: "-1" },
    { total_buy_count: -1 }, { total_buy_count: 1.5 }, { total_sell_token_amount: "-0.1" },
    { total_buy_usd: "" }, { total_sell_usd: "0x10" },
  ];
  for (const overrides of invalid) await assert.rejects(reader([response([row(overrides)])]).read(wallet), `accepted ${JSON.stringify(overrides)}`);
});

test("accepts null optional averages and keeps null distinct from zero", async () => {
  const snapshot = await reader([response([row({ average_buy_price_usd: null, average_sell_price_usd: null, unrealized_pnl_usd: null })])]).read(wallet);
  assert.equal(snapshot.tokens[0].averageBuyPriceUsd, null);
  assert.equal(snapshot.tokens[0].averageSellPriceUsd, null);
  assert.equal(snapshot.tokens[0].unrealizedPnlUsd, null);
  const nullNetwork = await reader([response([row()], { networkRows: [{ network: "solana", realized_pnl_usd: null, unrealized_pnl_usd: null, tokens: 1 }] })]).read(wallet);
  assert.equal(nullNetwork.tokens.length, 1);
});

test("rejects duplicate or partial network aggregates", async () => {
  await assert.rejects(reader([response([row()], { networkRows: [{ ...network, tokens: 1 }, { ...network, tokens: 1 }] })]).read(wallet), /inconsistent-pnl-network/u);
  await assert.rejects(reader([response([row()], { networkRows: [{ ...network, tokens: 2 }] })]).read(wallet), /inconsistent-pnl-network/u);
});

test("keeps page order stable by rejecting a repeated mint", async () => {
  const first = Array.from({ length: pnlPageSize - 1 }, (_, index) => row({ address: fillerMint(index) }));
  const pages = [response([...first, row({ address: usdc, decimals: 6 })], { total: pnlPageSize + 1 }),
    response([row({ address: usdc, decimals: 6 })], { total: pnlPageSize + 1 })];
  await assert.rejects(reader(pages).read(wallet), /duplicate-pnl-token/u);
});

test("typed snapshot keeps the fields needed by presentation", async () => {
  const snapshot = await reader([response([row()])]).read(wallet);
  const token: WalletPnlToken = snapshot.tokens[0];
  assert.equal(token.totalBuyCount, 3);
  assert.equal(token.totalSellUsd, "3.0031572166640617");
});
