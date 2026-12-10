import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { applySettlementToCache, refreshAfterSettlement, selectedPortfolioOptions } from "../lib/data/portfolio.mts";
import { walletPnlOptions } from "../lib/data/wallet-pnl.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { applyPortfolioSettlement, mergeScopedSettlement, type PortfolioSettlement, type SettlementPosition } from "../lib/portfolio/settlement.mts";
import { retainPortfolioEvidence } from "../lib/portfolio/view.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import type { Portfolio, Position } from "../lib/portfolio/holdings.mts";

const asset = verifiedAssets[0], wallet = "wallet", usdc = walletNetworks.mainnet;
const now = 1_000;
const base = { id: asset.assetId, issuerId: asset.assetId, ticker: asset.symbol, name: asset.name, underlying: "", exchange: null,
  type: null, logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: asset.underlyingIsin, description: "",
  mint: asset.mint, decimals: asset.decimals, tokenProgram: asset.tokenProgram, verification: "verified", halted: false } as const;
const position: Position = { asset: base, rawAmount: "100", decimals: asset.decimals, baseAmount: "0", uiAmount: "0", multiplier: 1,
  scaled: false, accounts: 2, quantityValidUntil: 5_000 };
const stock = (atoms: string) => ({ owner: wallet, mint: asset.mint, program: asset.tokenProgram, decimals: asset.decimals, atoms });
const dollars = (atoms: string) => ({ owner: wallet, mint: usdc.usdcMint, program: usdc.usdcProgram, decimals: 6, atoms });
function snapshot(): Portfolio {
  return { cluster: "mainnet", walletCount: 1, associatedWallets: [wallet], status: "fresh", fundsStatus: "fresh", positionsStatus: "fresh", fetchedAt: now,
    observationSlots: { sol: "10", tokenPrograms: { [asset.tokenProgram]: "10", [usdc.usdcProgram]: "10" } },
    solLamports: "1000", usdcTotalAtoms: "500", usdcAvailableAtoms: "500", walletBalances: [{ address: wallet, solLamports: "1000", usdcTotalAtoms: "500", usdcAvailableAtoms: "500" }],
    tokenAccounts: [{ address: "ata", ...stock("60"), state: "initialized" }, { address: "non-ata", ...stock("40"), state: "initialized" },
      { address: "usdc", ...dollars("500"), state: "initialized" }], positions: [position] };
}
function sale(): PortfolioSettlement {
  return { operationId: "sale", slot: "11", wallet, sol: { before: "1000", after: "990" }, tokens: [
    { address: "ata", before: stock("60"), after: stock("30") }, { address: "usdc", before: dollars("500"), after: dollars("700") },
  ] };
}
const minted: SettlementPosition = { position: { ...position, rawAmount: "0", accounts: 0 }, mint: { cluster: "mainnet", mint: asset.mint,
  decimals: asset.decimals, tokenProgram: asset.tokenProgram, multiplier: 1, scaled: false, validUntil: 5_000,
  clock: { slot: BigInt(10), unixTimestamp: BigInt(0), observedAt: now, validUntil: 5_000 } } };

test("finalized sale updates exact aggregate holdings, SOL and USDC without losing other accounts", () => {
  const prior = snapshot(), result = applyPortfolioSettlement(prior, sale(), now)!;
  assert.equal(result.positions[0].rawAmount, "70");
  assert.equal(result.positions[0].accounts, 2);
  assert.equal(result.tokenAccounts?.find(account => account.address === "non-ata")?.atoms, "40");
  assert.equal(result.solLamports, "990");
  assert.equal(result.walletBalances?.[0].usdcAvailableAtoms, "700");
  assert.equal(prior.positions[0].rawAmount, "100");
  assert.equal(applyPortfolioSettlement(result, sale(), now), result);
});
test("new positions and complete sales reflect exact account effects", () => {
  const prior = snapshot(); prior.positions = []; prior.tokenAccounts = prior.tokenAccounts!.filter(row => row.mint !== asset.mint);
  const buy: PortfolioSettlement = { operationId: "buy", slot: "11", wallet, sol: { before: "1000", after: "990" },
    tokens: [{ address: "new-ata", before: null, after: stock("30") }, { address: "usdc", before: dollars("500"), after: dollars("300") }] };
  const bought = applyPortfolioSettlement(prior, buy, now, minted)!;
  assert.equal(bought.positions[0].rawAmount, "30");
  assert.equal(bought.tokenAccounts?.find(row => row.address === "new-ata")?.state, "unknown");
  const sold: PortfolioSettlement = { operationId: "all", slot: "12", wallet, sol: { before: "990", after: "980" },
    tokens: [{ address: "new-ata", before: stock("30"), after: stock("0") }, { address: "usdc", before: dollars("300"), after: dollars("600") }] };
  assert.equal(applyPortfolioSettlement(bought, sold, now)?.positions.length, 0);
});
test("wallet changes, divergent accounts, older concurrent events and expired mint evidence fall back safely", () => {
  const original = snapshot();
  assert.equal(applyPortfolioSettlement(original, { ...sale(), wallet: "another" }, now), null);
  assert.equal(applyPortfolioSettlement(original, { ...sale(), tokens: [{ address: "ata", before: stock("59"), after: stock("30") }] }, now), null);
  assert.equal(applyPortfolioSettlement(original, sale(), 5_000), null);
  const applied = applyPortfolioSettlement(original, sale(), now)!;
  assert.equal(applyPortfolioSettlement(applied, { ...sale(), operationId: "older", slot: "10" }, now), null);
  assert.equal(applyPortfolioSettlement(applied, { ...sale(), operationId: "concurrent" }, now), null);
  const ordered: PortfolioSettlement = { operationId: "same-slot", slot: "11", wallet,
    sol: { before: "990", after: "980" }, tokens: [{ address: "ata", before: stock("30"), after: stock("20") }] };
  assert.equal(applyPortfolioSettlement(applied, ordered, now)?.positions[0].rawAmount, "60");
});
test("an RPC snapshot older than a settlement cannot replace the overlay", () => {
  const applied = applyPortfolioSettlement(snapshot(), sale(), now)!;
  const stale = { ...snapshot(), fetchedAt: 2_000 };
  assert.equal(retainPortfolioEvidence(applied, stale), applied);
  const failed: Portfolio = { ...stale, tokenAccounts: undefined, observationSlots: undefined, walletBalances: undefined,
    fundsStatus: "unavailable", positionsStatus: "unavailable", positions: [] };
  const retained = retainPortfolioEvidence(applied, failed);
  assert.equal(retained.settlementFloor, "11");
  assert.equal(retained.positionsStatus, "stale");
  assert.equal(retainPortfolioEvidence(retained, stale), retained);
  const fresh = { ...stale, observationSlots: { sol: "11", tokenPrograms: { [asset.tokenProgram]: "11", [usdc.usdcProgram]: "11" } } };
  assert.equal(retainPortfolioEvidence(applied, fresh), fresh);
});
test("settlement updates the shared query once without creating a disposed or different-wallet cache", () => {
  const client = new QueryClient(), key = selectedPortfolioOptions(wallet).queryKey;
  assert.equal(applySettlementToCache(client, wallet, sale(), now), false);
  client.setQueryData(key, snapshot());
  assert.equal(applySettlementToCache(client, wallet, sale(), now), true);
  assert.equal(client.getQueryData<Portfolio>(key)?.positions[0].rawAmount, "70");
  assert.equal(applySettlementToCache(client, wallet, sale(), now), true);
  assert.equal(client.getQueryData<Portfolio>(key)?.positions[0].rawAmount, "70");
  assert.equal(applySettlementToCache(client, "other", sale(), now), false);
  client.clear();
  assert.equal(applySettlementToCache(client, wallet, sale(), now), false);
  assert.equal(client.getQueryData(key), undefined);
});

test("scoped RPC fallback merges only affected holdings and prevents out-of-order responses", async t => {
  const client = new QueryClient(), key = selectedPortfolioOptions(wallet).queryKey;
  const secondAsset = verifiedAssets[1];
  const unrelated = { ...position, asset: { ...position.asset, id: secondAsset.assetId, mint: secondAsset.mint, tokenProgram: secondAsset.tokenProgram } };
  const initial = { ...snapshot(), positions: [position, unrelated] };
  client.setQueryData(key, initial);
  const requests: { url: string; finish: (response: Response) => void }[] = [];
  t.mock.method(globalThis, "fetch", (url: string) => new Promise<Response>(finish => { requests.push({ url, finish }); }));
  const first = refreshAfterSettlement(client, "a", "11", wallet, asset.assetId);
  const second = refreshAfterSettlement(client, "b", "12", wallet, asset.assetId);
  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /minSlot=11&asset=/u);
  const scoped = (slot: string, raw: string, sol: string): Portfolio => ({ ...snapshot(), scopeMint: asset.mint,
    fetchedAt: 2_000, observationSlots: { sol: slot, tokenPrograms: { [asset.tokenProgram]: slot, [usdc.usdcProgram]: slot } },
    solLamports: sol, walletBalances: [{ address: wallet, solLamports: sol, usdcTotalAtoms: "500", usdcAvailableAtoms: "500" }],
    positions: [{ ...position, rawAmount: raw, accounts: 1 }],
    tokenAccounts: [{ address: "ata", ...stock(raw), state: "initialized" }, { address: "usdc", ...dollars("500"), state: "initialized" }] });
  requests[1].finish(Response.json(scoped("14", "70", "970")));
  await second;
  assert.equal(client.getQueryData<Portfolio>(key)?.positionsStatus, "stale");
  requests[0].finish(Response.json(scoped("13", "80", "980")));
  await first;
  const result = client.getQueryData<Portfolio>(key)!;
  assert.equal(result.positionsStatus, "fresh");
  assert.equal(result.positions.find(item => item.asset.mint === asset.mint)?.rawAmount, "70");
  assert.deepEqual(result.positions.find(item => item.asset.mint === secondAsset.mint), unrelated);
  assert.equal(result.solLamports, "970");
  assert.equal(result.focusedSlots?.mints[asset.mint], "14");
  assert.deepEqual(result.pendingSettlements, []);
  const olderFull = { ...snapshot(), observationSlots: { sol: "13", tokenPrograms: { [asset.tokenProgram]: "13", [usdc.usdcProgram]: "13" } } };
  assert.equal(retainPortfolioEvidence(result, olderFull), result);
  assert.equal(mergeScopedSettlement({ ...result, pendingSettlements: ["c"] }, { ...scoped("15", "10", "900"), usdcTotalAtoms: "999" }, wallet, "c", asset.mint), null);
  client.clear();
});

test("settlement invalidates the wallet P&L query", async t => {
  const client = new QueryClient();
  const pnlKey = walletPnlOptions(wallet, "scope").queryKey;
  client.setQueryData(pnlKey, { retrievedAt: 1, complete: true, tokens: [] });
  t.mock.method(globalThis, "fetch", async () => Response.json({}));
  await refreshAfterSettlement(client, "pnl", "11", wallet);
  assert.equal(client.getQueryState(pnlKey)?.isInvalidated, true);
  client.setQueryData(selectedPortfolioOptions(wallet).queryKey, snapshot());
  client.setQueryData(pnlKey, { retrievedAt: 2, complete: true, tokens: [] });
  assert.equal(applySettlementToCache(client, wallet, sale(), now), true);
  assert.equal(client.getQueryState(pnlKey)?.isInvalidated, true);
});
