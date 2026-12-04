import test from "node:test";
import assert from "node:assert/strict";
import { createSolanaRpc } from "@solana/kit";
import { createCoinGeckoWalletReader } from "../lib/portfolio/coingecko-wallet.mts";
import { tokenPrograms, type Asset } from "../lib/xstocks/catalog.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";

const wallet = "11111111111111111111111111111111";
const mint = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
const asset: Asset = { id: "aaplx", issuerId: "aaplx", ticker: "AAPLx", name: "Apple", underlying: "", exchange: null, type: "stock", logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: null, description: "", mint, decimals: 8, tokenProgram: tokenPrograms[1], verification: "verified", halted: false };
const clock = { owner: "Sysvar1111111111111111111111111111111111111", executable: false, data: { parsed: { type: "clock", info: { slot: BigInt(123), unixTimestamp: Math.floor(Date.now() / 1000) } } } };
const mintAccount = { owner: tokenPrograms[1], executable: false, data: { program: "spl-token-2022", space: 300, parsed: { type: "mint", info: { isInitialized: true, decimals: 8, extensions: [{ extension: "scaledUiAmountConfig", state: { multiplier: "2", newMultiplier: "2", newMultiplierEffectiveTimestamp: "100" } }] } } } };
const rpc = new Proxy(createSolanaRpc("https://api.mainnet-beta.solana.com"), { get: () => () => ({ send: async () => ({ context: { slot: BigInt(123) }, value: [mintAccount, clock] }) }) });
const observedAt = new Date(Date.now() - 10_000).toISOString();
const networks = [{ network: "solana", last_updated_at: observedAt }];
const rows = [
  { network: "solana", address: "native", token_type: "native", decimals: 9, balance_raw: "40653342" },
  { network: "solana", address: walletNetworks.mainnet.usdcMint, token_type: "spl", decimals: 6, balance_raw: "9000000" },
  { network: "solana", address: mint, token_type: "spl", decimals: 8, balance_raw: "286420", balance: "0.0028642", price_usd: "300", value_usd: "0.85926" },
];
function reader(data: Record<string, unknown>[] = rows) {
  const paths: string[] = [];
  const get = async (path: string) => { paths.push(path); return { data: { attributes: { wallet_address: wallet, total_holdings: data.length, networks, balances: data } } }; };
  return { read: createCoinGeckoWalletReader(rpc, [asset], get), paths };
}
test("wallet balances use exact atoms and consistent base-unit pricing is converted to scaled units", async () => {
  const { read, paths } = reader(); const result = await read(wallet);
  assert.equal(result.indexedAt, Date.parse(observedAt)); assert.ok(result.fetchedAt > result.indexedAt!);
  assert.equal(result.solLamports, "40653342"); assert.equal(result.usdcTotalAtoms, "9000000");
  assert.equal(result.positions[0].rawAmount, "286420"); assert.equal(result.positions[0].uiAmount, "0.0057284");
  assert.ok(Math.abs(result.positions[0].indicativePriceUsd! - 150) < 0.0001);
  assert.equal(result.positions[0].indicativeValueUsd, 0.85926);
  assert.match(paths[0], /networks=solana&per_page=100&page=1/u);
});
test("mismatched value or quantity withholds valuation", async () => {
  const data = rows.map(row => row.address === mint ? { ...row, value_usd: "12" } : row);
  const result = await reader(data).read(wallet);
  assert.equal(result.positions[0].indicativeValueUsd, null);
  assert.equal(result.positions[0].indicativePriceUsd, null);
});
test("incomplete pagination and duplicate supported assets fail closed", async () => {
  const missing = createCoinGeckoWalletReader(rpc, [asset], async () => ({ data: { attributes: { wallet_address: wallet, total_holdings: 2, networks, balances: [] } } }));
  await assert.rejects(missing(wallet));
  await assert.rejects(reader([...rows, rows[2]]).read(wallet));
});
test("reads every page and rejects inconsistent totals", async () => {
  const filler = Array.from({ length: 100 }, (_, i) => ({ network: "solana", address: `ignored-${i}`, token_type: "spl" }));
  const pages: number[] = [];
  const get = async (path: string) => {
    const page = Number(new URL(`https://example.com${path}`).searchParams.get("page")); pages.push(page);
    return { data: { attributes: { wallet_address: wallet, total_holdings: 103, networks, balances: page === 1 ? filler : rows } } };
  };
  const result = await createCoinGeckoWalletReader(rpc, [asset], get)(wallet);
  assert.deepEqual(pages, [1, 2]); assert.equal(result.usdcTotalAtoms, "9000000");
  const inconsistent = async (path: string) => {
    const page = Number(new URL(`https://example.com${path}`).searchParams.get("page"));
    return { data: { attributes: { wallet_address: wallet, total_holdings: page === 1 ? 103 : 104, networks, balances: page === 1 ? filler : rows } } };
  };
  await assert.rejects(createCoinGeckoWalletReader(rpc, [asset], inconsistent)(wallet));
});

test("provider timestamps are validated and the oldest page observation is retained", async () => {
  const old = new Date(Date.now() - 120_000).toISOString();
  const filler = Array.from({ length: 100 }, (_, i) => ({ network: "solana", address: `ignored-${i}`, token_type: "spl" }));
  const get = async (path: string) => {
    const page = Number(new URL(`https://example.com${path}`).searchParams.get("page"));
    return { data: { attributes: { wallet_address: wallet, total_holdings: 103,
      networks: [{ network: "solana", last_updated_at: page === 1 ? observedAt : old }], balances: page === 1 ? filler : rows } } };
  };
  const result = await createCoinGeckoWalletReader(rpc, [asset], get)(wallet);
  assert.equal(result.indexedAt, Date.parse(old));
  for (const timestamp of ["invalid", "2026-02-30T00:00:00Z", new Date(Date.now() + 60_000).toISOString()]) {
    const bad = async () => ({ data: { attributes: { wallet_address: wallet, total_holdings: 3,
      networks: [{ network: "solana", last_updated_at: timestamp }], balances: rows } } });
    await assert.rejects(createCoinGeckoWalletReader(rpc, [asset], bad)(wallet));
  }
  const empty = async () => ({ data: { attributes: { wallet_address: wallet, total_holdings: 0, networks: [], balances: [] } } });
  await assert.rejects(createCoinGeckoWalletReader(rpc, [asset], empty)(wallet));
  const observedEmpty = async () => ({ data: { attributes: { wallet_address: wallet, total_holdings: 0, networks, balances: [] } } });
  const resultEmpty = await createCoinGeckoWalletReader(rpc, [asset], observedEmpty)(wallet);
  assert.equal(resultEmpty.indexedAt, Date.parse(observedAt));
  assert.equal(resultEmpty.solLamports, "0");
  assert.deepEqual(resultEmpty.positions, []);
});
