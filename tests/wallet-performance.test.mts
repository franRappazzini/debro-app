import assert from "node:assert/strict";
import test from "node:test";
import { tokenPrograms, type Asset } from "../lib/xstocks/catalog.mts";
import type { WalletPnlToken } from "../lib/portfolio/coingecko-pnl.mts";
import type { Position } from "../lib/portfolio/holdings.mts";
import { performanceTone, walletPerformance, walletPerformancePresentation, walletPnlFreshMs } from "../lib/portfolio/performance.mts";

const wallet = "11111111111111111111111111111111";
const mint = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const asset: Asset = { id: "aaplx", issuerId: "aaplx", ticker: "AAPLx", name: "Apple", underlying: "", exchange: null,
  type: "stock", logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: null, description: "",
  mint, decimals: 8, tokenProgram: tokenPrograms[1], verification: "verified", halted: false };

function position(overrides: Partial<Position> = {}): Position {
  return { asset, rawAmount: "285386", decimals: 8, baseAmount: "0.00285386", uiAmount: "0.00285386",
    multiplier: 1, scaled: false, accounts: 1, ...overrides };
}
function token(overrides: Partial<WalletPnlToken> = {}): WalletPnlToken {
  return { network: "solana", mint, decimals: 8,
    realizedPnlUsd: "-0.000635851583586926373261002720277",
    unrealizedPnlUsd: "-0.013728565653060875626738997288978",
    averageBuyPriceUsd: "350.290848691408959664012599528",
    averageSellPriceUsd: "350.216698113857231485433473972",
    totalBuyCount: 3, totalSellCount: 3,
    totalBuyTokenAmount: "0.011429", totalSellTokenAmount: "0.00857514",
    totalBuyUsd: "4.003474109694113", totalSellUsd: "3.0031572166640617", ...overrides };
}
const snapshot = (tokens: WalletPnlToken[]) => ({ wallet, retrievedAt: 111, tokens });
const view = (tokens: WalletPnlToken[], positions: Position[], isXStock?: (mint: string) => boolean, complete = true, known = true, now?: number) =>
  walletPerformance(snapshot(tokens), positions, isXStock, complete, known, now);
const row = (result: NonNullable<ReturnType<typeof view>>, target = mint) => result.tokens.get(target)!;
const bought = (overrides: Partial<WalletPnlToken> = {}) => token({ totalBuyCount: 1, totalSellCount: 0, totalBuyTokenAmount: "0.01",
  totalBuyUsd: "3.5", averageBuyPriceUsd: "350", totalSellTokenAmount: "0", totalSellUsd: "0", averageSellPriceUsd: "0",
  unrealizedPnlUsd: "0.5", realizedPnlUsd: "0", ...overrides });

test("a complete verified basis shows per-metric results and separate summary coverage", () => {
  const result = view([token()], [position()])!;
  const item = row(result);
  // The fixture has sells, so the all-history average is not this holding's basis.
  assert.equal(item.averageBuyPriceUsd, null);
  assert.equal(item.averageBuyReason, "after-sell");
  assert.equal(item.unrealizedPnlUsd, "-0.013728565653060875626738997288978");
  assert.equal(item.unrealizedReason, null);
  assert.equal(item.realizedPnlUsd, "-0.000635851583586926373261002720277");
  assert.equal(item.realizedReason, null);
  assert.deepEqual(result.summary.realized, { value: "-0.000635851583586926373261002720277", known: 1, expected: null, complete: false });
  assert.deepEqual(result.summary.unrealized, { value: "-0.013728565653060875626738997288978", known: 1, expected: 1, complete: true });
});

test("average buy is shown only before a sell makes it incompatible with the holding", () => {
  const result = view([bought()], [position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.01" })])!;
  assert.equal(row(result).averageBuyPriceUsd, "350");
  assert.equal(row(result).averageBuyReason, null);
  assert.equal(result.summary.unrealized.value, "0.5");
  assert.equal(result.summary.unrealized.complete, true);
});

test("only exact xStock mints contribute; unrelated crypto is never summed", () => {
  const other = token({ mint: usdc, decimals: 6, realizedPnlUsd: "3.967037553530585", unrealizedPnlUsd: null,
    averageBuyPriceUsd: "1.0022395844426128", averageSellPriceUsd: "0.9994871513375754",
    totalBuyCount: 5, totalSellCount: 7, totalBuyTokenAmount: "4.991897", totalSellTokenAmount: "8.974717",
    totalBuyUsd: "5.003076774860326", totalSellUsd: "8.970114328390911" });
  const result = view([token(), other], [position()], value => value === mint)!;
  assert.equal(result.tokens.has(usdc), false);
  assert.equal(result.summary.realized.value, "-0.000635851583586926373261002720277");
  assert.equal(result.summary.unrealized.value, "-0.013728565653060875626738997288978");
});

test("null is unavailable, not zero; an exact zero stays zero", () => {
  const result = view([token({ unrealizedPnlUsd: null, realizedPnlUsd: "0" })], [position()])!;
  assert.equal(row(result).unrealizedPnlUsd, null);
  assert.equal(row(result).unrealizedReason, "cost-basis");
  assert.equal(result.summary.realized.value, "0");
  assert.equal(result.summary.realized.known, 1);
  assert.equal(result.summary.unrealized.value, null);
  assert.equal(result.summary.unrealized.known, 0);
  assert.equal(result.summary.unrealized.complete, false);
});

test("negative and zero values keep their sign and tone", () => {
  const result = view([token({ realizedPnlUsd: "-1.5", unrealizedPnlUsd: "0" })], [position()])!;
  assert.equal(result.summary.realized.value, "-1.5");
  assert.equal(result.summary.unrealized.value, "0");
  assert.equal(performanceTone("-1.5"), "negative");
  assert.equal(performanceTone("0"), "neutral");
  assert.equal(performanceTone("2.5"), "positive");
  assert.equal(performanceTone(null), "neutral");
});

test("a closed xStock contributes realized P&L while unrealized is a known zero", () => {
  const closed = token({ unrealizedPnlUsd: null, realizedPnlUsd: "1.25",
    totalBuyTokenAmount: "0.01", totalSellTokenAmount: "0.01", totalBuyUsd: "3.5", totalSellUsd: "3.5",
    averageBuyPriceUsd: "350", averageSellPriceUsd: "350", totalBuyCount: 1, totalSellCount: 1 });
  const result = view([closed], [])!;
  assert.equal(result.summary.realized.value, "1.25");
  assert.equal(result.summary.realized.known, 1);
  // Closed history is not enumerable, so returned rows never prove full coverage.
  assert.equal(result.summary.realized.expected, null);
  assert.equal(result.summary.realized.complete, false);
  assert.deepEqual(result.summary.unrealized, { value: "0", known: 0, expected: 0, complete: true });
});

test("a transfer-in without cost basis reports reasons per metric instead of one blanket rejection", () => {
  const transferred = token({ totalBuyCount: 0, totalBuyTokenAmount: "0", totalBuyUsd: "0", averageBuyPriceUsd: "0",
    totalSellCount: 0, totalSellTokenAmount: "0", totalSellUsd: "0", averageSellPriceUsd: "0",
    realizedPnlUsd: "0", unrealizedPnlUsd: null });
  const result = view([transferred], [position()])!;
  assert.equal(row(result).averageBuyReason, "cost-basis");
  assert.equal(row(result).unrealizedReason, "quantity-mismatch");
  assert.equal(row(result).realizedReason, "quantity-mismatch");
  assert.equal(result.summary.realized.value, null);
  assert.equal(result.summary.unrealized.value, null);
});

test("a traded balance that differs from the on-chain holding withholds each affected metric", () => {
  const result = view([token()], [position({ baseAmount: "0.002", rawAmount: "200000", uiAmount: "0.002" })])!;
  assert.equal(row(result).averageBuyReason, "quantity-mismatch");
  assert.equal(row(result).unrealizedReason, "quantity-mismatch");
  assert.equal(row(result).realizedReason, "quantity-mismatch");
  assert.equal(result.summary.realized.value, null);
  assert.equal(result.summary.unrealized.value, null);
});

test("a mismatch that equals the scaled display amount is reported as a unit mismatch", () => {
  const result = view([bought({ totalBuyTokenAmount: "0.02", totalBuyUsd: "7" })],
    [position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.02", multiplier: 2, scaled: true })])!;
  assert.equal(row(result).averageBuyReason, "unit-mismatch");
  assert.equal(row(result).unrealizedReason, "unit-mismatch");
  assert.equal(row(result).realizedReason, "unit-mismatch");
  assert.equal(result.summary.unrealized.value, null);
});

test("a closed transferred token withholds realized but keeps the known-zero unrealized population", () => {
  const closed = token({ totalBuyCount: 0, totalBuyTokenAmount: "0", totalBuyUsd: "0", averageBuyPriceUsd: "0",
    totalSellCount: 2, totalSellTokenAmount: "0.01", totalSellUsd: "3.5", averageSellPriceUsd: "350",
    realizedPnlUsd: "3.5", unrealizedPnlUsd: null });
  const result = view([closed], [])!;
  assert.equal(row(result).realizedReason, "quantity-mismatch");
  assert.equal(result.summary.realized.value, null);
  assert.equal(result.summary.unrealized.value, "0");
  assert.equal(result.summary.unrealized.complete, true);
});

test("a holding with no provider row reports a missing row and an unrealized population gap", () => {
  const result = view([], [position()])!;
  const item = row(result);
  assert.equal(item.averageBuyReason, "missing");
  assert.equal(item.unrealizedReason, "missing");
  assert.equal(item.realizedReason, "missing");
  assert.equal(result.summary.realized.value, null);
  assert.deepEqual(result.summary.unrealized, { value: null, known: 0, expected: 1, complete: false });
});

test("a scaled multiplier normalizes average buy into displayed units without rescaling USD P&L", () => {
  const result = view([bought()], [position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.02", multiplier: 2, scaled: true })])!;
  assert.equal(row(result).averageBuyPriceUsd, "175");
  assert.equal(row(result).unrealizedPnlUsd, "0.5");
  assert.equal(row(result).realizedPnlUsd, "0");
  assert.equal(result.summary.unrealized.value, "0.5");
});

test("a multiplier in exponent notation is expanded before conversion", () => {
  const result = view([bought({ unrealizedPnlUsd: "0", realizedPnlUsd: "0" })],
    [position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.000000001", multiplier: 1e-7, scaled: true })])!;
  assert.equal(row(result).averageBuyPriceUsd, "3500000000");
});

test("expired multiplier evidence withholds the converted average but keeps USD P&L", () => {
  const scaled = position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.02", multiplier: 2,
    scaled: true, quantityValidUntil: 2_000, multiplierChangeAt: 5_000 });
  const at = (now: number, target = scaled) => view([bought()], [target], undefined, true, true, now)!;
  assert.equal(row(at(1_999)).averageBuyPriceUsd, "175");
  assert.equal(row(at(1_999)).unrealizedPnlUsd, "0.5");
  for (const now of [2_000, 5_000]) {
    assert.equal(row(at(now)).averageBuyPriceUsd, null);
    assert.equal(row(at(now)).averageBuyReason, "multiplier-stale");
    assert.equal(row(at(now)).unrealizedPnlUsd, "0.5");
    assert.equal(at(now).summary.unrealized.value, "0.5");
  }
  // The scheduled multiplier change is guarded independently of mint-evidence expiry.
  const scheduled = { ...scaled, quantityValidUntil: 10_000 };
  assert.equal(row(at(4_999, scheduled)).averageBuyPriceUsd, "175");
  assert.equal(row(at(5_000, scheduled)).averageBuyPriceUsd, null);
  assert.equal(row(at(5_000, scheduled)).unrealizedPnlUsd, "0.5");
  // No conversion is applied to an unscaled position, so no multiplier guard is needed.
  const plain = position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.01", multiplier: 1, scaled: false, quantityValidUntil: 1_000 });
  assert.equal(row(at(2_000, plain)).averageBuyPriceUsd, "350");
});

test("a scaled holding with sells keeps USD P&L and withholds the all-history average", () => {
  const result = view([token()], [position({ multiplier: 2, scaled: true, uiAmount: "0.00570772" })])!;
  assert.equal(row(result).averageBuyPriceUsd, null);
  assert.equal(row(result).averageBuyReason, "after-sell");
  assert.equal(row(result).unrealizedPnlUsd, "-0.013728565653060875626738997288978");
  assert.equal(row(result).realizedPnlUsd, "-0.000635851583586926373261002720277");
});

test("a missing or rounded sell average never hides independently valid buy metrics", () => {
  const result = view([token({ averageSellPriceUsd: null })], [position()])!;
  assert.equal(row(result).unrealizedPnlUsd, "-0.013728565653060875626738997288978");
  assert.equal(row(result).realizedPnlUsd, "-0.000635851583586926373261002720277");
  const rounded = view([token({ averageSellPriceUsd: "1" })], [position()])!;
  assert.equal(row(rounded).unrealizedReason, null);
});

test("inconsistent buy averages, counts or decimals are withheld with a per-metric reason", () => {
  assert.equal(row(view([token({ averageBuyPriceUsd: "1" })], [position()])!).averageBuyReason, "inconsistent");
  assert.equal(row(view([token({ averageBuyPriceUsd: "1" })], [position()])!).unrealizedReason, "inconsistent");
  assert.equal(row(view([token()], [position({ decimals: 6 })])!).realizedReason, "inconsistent");
  assert.equal(row(view([token({ totalBuyCount: 2, totalBuyUsd: "0" })], [position()])!).unrealizedReason, "inconsistent");
});

test("a zero-cost sell history cannot present realized P&L", () => {
  const zeroCost = token({ totalBuyCount: 0, totalBuyTokenAmount: "0", totalBuyUsd: "0", averageBuyPriceUsd: "0" });
  const result = view([zeroCost], [position({ baseAmount: "0.003", uiAmount: "0.003", rawAmount: "300000" })])!;
  assert.equal(row(result).realizedPnlUsd, null);
  assert.equal(result.summary.realized.value, null);
});

test("the screenshot case sums only accepted unrealized values over the verified holding population", () => {
  const holding = (mintSuffix: string, baseAmount: string): Position => position({
    asset: { ...asset, id: mintSuffix, ticker: mintSuffix, mint: `mint-${mintSuffix}` },
    baseAmount, rawAmount: baseAmount.replace(".", ""), uiAmount: baseAmount,
  });
  const trade = (mintSuffix: string, unrealized: string, soldAmount = "0.001"): WalletPnlToken => token({
    mint: `mint-${mintSuffix}`, realizedPnlUsd: "0",
    unrealizedPnlUsd: unrealized,
    averageBuyPriceUsd: "1000", averageSellPriceUsd: "1000",
    totalBuyCount: 2, totalSellCount: 1,
    totalBuyTokenAmount: "0.002", totalSellTokenAmount: soldAmount,
    totalBuyUsd: "2", totalSellUsd: "1",
  });
  const positions = [
    holding("SPYx", "0.001"), holding("AAPLx", "0.001"), holding("TSLAx", "0.002"), holding("KOx", "0.003"),
  ];
  const tokens = [
    trade("SPYx", "-0.044"), trade("AAPLx", "-0.01634"), trade("TSLAx", "-9"), trade("KOx", "-9"),
  ];
  const result = view(tokens, positions)!;
  assert.equal(result.summary.unrealized.value, "-0.06034");
  assert.equal(result.summary.unrealized.known, 2);
  assert.equal(result.summary.unrealized.expected, 4);
  assert.equal(result.summary.unrealized.complete, false);
  assert.equal(result.summary.realized.value, "0");
  assert.equal(result.summary.realized.known, 2);
  assert.equal(result.summary.realized.expected, null);
  assert.equal(result.summary.realized.complete, false);
});

test("incomplete provider coverage keeps verified values but never marks the summary complete", () => {
  const result = view([token()], [position()], undefined, false)!;
  assert.equal(row(result).unrealizedPnlUsd, "-0.013728565653060875626738997288978");
  assert.equal(result.summary.realized.value, "-0.000635851583586926373261002720277");
  assert.equal(result.summary.unrealized.value, "-0.013728565653060875626738997288978");
  assert.equal(result.summary.unrealized.complete, false);
});

test("unknown holdings are never mistaken for closed positions", () => {
  const result = view([token()], [], undefined, true, false)!;
  assert.equal(row(result).unrealizedReason, "holdings-unknown");
  assert.equal(row(result).realizedReason, "holdings-unknown");
  assert.equal(result.summary.unrealized.value, null);
  assert.equal(result.summary.unrealized.expected, null);
  assert.equal(result.summary.unrealized.complete, false);
  assert.equal(result.summary.realized.value, null);
  assert.equal(result.summary.realized.expected, null);
});

test("a zero trade balance stays a closed row even when holdings are unknown", () => {
  const closed = token({ totalBuyCount: 1, totalSellCount: 1, totalBuyTokenAmount: "0.01", totalSellTokenAmount: "0.01",
    totalBuyUsd: "3.5", totalSellUsd: "3.5", averageBuyPriceUsd: "350", averageSellPriceUsd: "350",
    realizedPnlUsd: "1.25", unrealizedPnlUsd: null });
  const result = view([closed], [], undefined, true, false)!;
  assert.equal(row(result).realizedPnlUsd, "1.25");
  assert.equal(result.summary.realized.value, "1.25");
  assert.equal(result.summary.unrealized.value, null);
  // Provider floating-point noise around a closed balance uses the same bounded comparison.
  const noisy = token({ ...closed, totalBuyTokenAmount: "0.010000000001", averageBuyPriceUsd: "350" });
  assert.equal(view([noisy], [], undefined, true, false)!.summary.realized.value, "1.25");
});

test("last-good presentation marks a failed refetch stale and never fabricates data", () => {
  const stale = walletPerformancePresentation({ data: { retrievedAt: 1, tokens: [token()] }, failed: true, positions: [position()], positionsKnown: true });
  assert.equal(stale.stale, true);
  assert.equal(stale.view!.summary.unrealized.value, "-0.013728565653060875626738997288978");
  const holdings = walletPerformancePresentation({ data: { retrievedAt: 1, tokens: [token()] }, failed: false, positions: [position()], positionsKnown: true, positionsStale: true, now: 2 });
  assert.equal(holdings.stale, false);
  assert.equal(holdings.view!.holdingsStale, true);
  assert.equal(holdings.view!.summary.unrealized.complete, false);
  const failed = walletPerformancePresentation({ failed: true, positions: [], positionsKnown: false });
  assert.equal(failed.stale, false);
  assert.equal(failed.view, null);
});

test("an old observation is stale without any failed request", () => {
  const data = { retrievedAt: 1_000, tokens: [token()] };
  const atBoundary = walletPerformancePresentation({ data, failed: false, positions: [position()], positionsKnown: true, now: 1_000 + walletPnlFreshMs });
  assert.equal(atBoundary.stale, false);
  const aged = walletPerformancePresentation({ data, failed: false, positions: [position()], positionsKnown: true, now: 1_000 + walletPnlFreshMs + 1 });
  assert.equal(aged.stale, true);
  assert.equal(aged.view!.summary.unrealized.value, "-0.013728565653060875626738997288978");
  const invalid = walletPerformancePresentation({ data: { ...data, retrievedAt: 0 }, failed: false, positions: [position()], positionsKnown: true, now: 2_000 });
  assert.equal(invalid.stale, true);
});

test("provider floating-point noise still reconciles the exact holding", () => {
  const spy = token({ totalBuyCount: 2, totalSellCount: 0,
    totalBuyTokenAmount: "0.0027535299999999997", totalSellTokenAmount: "0",
    totalBuyUsd: "1.9935071218851799", totalSellUsd: "0", averageSellPriceUsd: "0",
    averageBuyPriceUsd: "723.982350613641441057371876861",
    unrealizedPnlUsd: "-0.025976458599301800364542600140637", realizedPnlUsd: "0.0" });
  const result = view([spy], [position({ baseAmount: "0.00275353", uiAmount: "0.00275353", rawAmount: "275353" })])!;
  assert.equal(row(result).unrealizedReason, null);
  assert.equal(result.summary.unrealized.value, "-0.025976458599301800364542600140637");
});

test("stale holdings keep their values but never claim complete unrealized coverage", () => {
  const result = walletPerformance(snapshot([token()]), [position()], undefined, true, true, undefined, true)!;
  assert.equal(result.holdingsStale, true);
  assert.equal(result.summary.unrealized.value, "-0.013728565653060875626738997288978");
  assert.equal(result.summary.unrealized.known, 1);
  assert.equal(result.summary.unrealized.expected, 1);
  assert.equal(result.summary.unrealized.complete, false);
  assert.equal(walletPerformance(snapshot([token()]), [position()])!.holdingsStale, false);
});

test("a stale empty holdings list never presents a zero unrealized total as verified", () => {
  const closed = token({ totalBuyCount: 1, totalSellCount: 1, totalBuyTokenAmount: "0.01", totalSellTokenAmount: "0.01",
    totalBuyUsd: "3.5", totalSellUsd: "3.5", averageBuyPriceUsd: "350", averageSellPriceUsd: "350",
    realizedPnlUsd: "1.25", unrealizedPnlUsd: null });
  const result = walletPerformance(snapshot([closed]), [], undefined, true, true, undefined, true)!;
  assert.equal(result.summary.unrealized.expected, 0);
  assert.equal(result.summary.unrealized.value, null);
  assert.equal(result.summary.unrealized.complete, false);
});

test("no snapshot or no xStock evidence yields no performance view", () => {
  assert.equal(walletPerformance(undefined, []), null);
  assert.equal(walletPerformance(snapshot([]), []), null);
  assert.equal(walletPerformance(snapshot([]), [position()], () => false), null);
});
