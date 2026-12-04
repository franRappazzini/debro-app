import assert from "node:assert/strict";
import { test } from "node:test";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { createMainnetPortfolioPrices } from "../lib/portfolio/mainnet-prices.mts";
import type { Position, Portfolio } from "../lib/portfolio/holdings.mts";
import { estimatedTotal, mainnetPositionValue, portfolioState, retainPortfolioEvidence } from "../lib/portfolio/view.mts";
import { createJupiterQuoteLoader } from "../lib/transactions/jupiter-quote.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";

test("the five verified xStocks use a cached USD value for one unscaled token", async () => {
  let now = 1_000;
  let calls = 0;
  let available = true;
  const load = createJupiterQuoteLoader(async (request, _signal, optional) => {
    assert.equal(optional, true);
    assert.equal(request.inputAtoms, "100000000");
    assert.equal(request.outputMint, walletNetworks.mainnet.usdcMint);
    calls++;
    const body = { inputMint: request.inputMint, outputMint: request.outputMint, inAmount: request.inputAtoms,
      inUsdValue: 350, outAmount: "349000000", otherAmountThreshold: "349000000", router: "metis",
      transaction: null, taker: null, swapMode: "ExactIn", slippageBps: 0, priceImpact: 0 };
    return available ? { kind: "response", status: 200, body } : { kind: "timeout" };
  }, () => now);
  const price = createMainnetPortfolioPrices(load, () => now);
  const assets = ["aaplx", "nvdax", "tslax", "spyx", "qqqx"].map(id => verifiedAssets.find(asset => asset.assetId === id)!);
  for (const [index, asset] of assets.entries()) {
    const [first, other] = await Promise.all([price(asset.mint), price(asset.mint)]);
    assert.ok(first);
    assert.equal(first.basis, "unscaled-token");
    assert.equal(first.denomination, "USD");
    assert.equal(first.usdPerBaseToken, 350);
    assert.deepEqual(first, other);
    assert.deepEqual(first, await price(asset.mint));
    assert.equal(calls, index + 1);
  }
  const [{ mint }] = assets;
  const position = { rawAmount: "286420", baseAmount: "0.0028642", uiAmount: "0.00287509",
    multiplier: 1.003802, scaled: true, quantityValidUntil: 70_000 } as Position;
  const evidence = await price(mint);
  assert.deepEqual(mainnetPositionValue(position, evidence, now), {
    value: 0.0028642 * 350, priceUsd: 350 / 1.003802, stale: false,
  });
  assert.equal(estimatedTotal([mainnetPositionValue(position, evidence, now)!.value, null]), null);
  assert.equal(await price("unsupported"), undefined);
  assert.equal(calls, 5);

  now += 60_000;
  available = false;
  assert.deepEqual(await price(mint), evidence);
  assert.equal(mainnetPositionValue(position, evidence, now)?.stale, true);
  assert.equal(calls, 6);
  assert.deepEqual(await price(mint), evidence);
  assert.equal(calls, 6);
  now += 840_000;
  assert.equal(await price(mint), undefined);
  assert.equal(mainnetPositionValue(position, evidence, now), null);
});

test("failed partial reads retain only the same network and wallet set's snapshot", () => {
  const position = { rawAmount: "286420" } as Position;
  const previous: Portfolio = { status: "fresh", cluster: "mainnet", walletCount: 1,
    associatedWallets: ["wallet-a"], positions: [position], positionsStatus: "fresh", fundsStatus: "fresh", fetchedAt: 1_000,
    walletBalances: [{ address: "wallet-a", solLamports: "40500000", usdcAvailableAtoms: "9000000", usdcTotalAtoms: "9000000" }],
  };
  const unavailable = { ...previous, positions: [], positionsStatus: "unavailable", fundsStatus: "unavailable",
    walletBalances: undefined, fetchedAt: 10_000 } as const;
  const next = retainPortfolioEvidence(previous, { ...unavailable, positions: [] });
  assert.equal(portfolioState(next, false, 10_000), "stale");
  assert.equal(next.positionsFetchedAt, 1_000);
  assert.deepEqual(next.positions, [position]);
  assert.deepEqual(next.walletBalances, previous.walletBalances);
  for (const input of [{ ...unavailable, positions: [], associatedWallets: ["wallet-b"] },
    { ...unavailable, positions: [], cluster: "devnet" as const }]) {
    assert.equal(retainPortfolioEvidence(previous, input), input);
  }
});
