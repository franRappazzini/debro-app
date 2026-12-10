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

test("a complete verified basis shows unrealized and realized", () => {
  const result = view([token()], [position()])!;
  const row = result.tokens.get(mint)!;
  // The fixture has sells, so the all-history average is not this holding's basis.
  assert.equal(row.averageBuyPriceUsd, null);
  assert.equal(row.unrealizedPnlUsd, "-0.013728565653060875626738997288978");
  assert.equal(row.realizedPnlUsd, "-0.000635851583586926373261002720277");
  assert.equal(row.reason, null);
  assert.equal(result.summary.realizedPnlUsd, "-0.000635851583586926373261002720277");
  assert.equal(result.summary.unrealizedPnlUsd, "-0.013728565653060875626738997288978");
  assert.equal(result.summary.partial, false);
});

test("average buy is shown only before a sell makes it incompatible with the holding", () => {
  const bought = token({ totalBuyCount: 1, totalSellCount: 0, totalBuyTokenAmount: "0.01", totalBuyUsd: "3.5",
    averageBuyPriceUsd: "350", totalSellTokenAmount: "0", totalSellUsd: "0", averageSellPriceUsd: "0",
    unrealizedPnlUsd: "0.5", realizedPnlUsd: "0" });
  const result = view([bought], [position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.01" })])!;
  assert.equal(result.tokens.get(mint)!.averageBuyPriceUsd, "350");
  assert.equal(result.summary.unrealizedPnlUsd, "0.5");
});

test("only exact xStock mints contribute; unrelated crypto is never summed", () => {
  const other = token({ mint: usdc, decimals: 6, realizedPnlUsd: "3.967037553530585", unrealizedPnlUsd: null,
    averageBuyPriceUsd: "1.0022395844426128", averageSellPriceUsd: "0.9994871513375754",
    totalBuyCount: 5, totalSellCount: 7, totalBuyTokenAmount: "4.991897", totalSellTokenAmount: "8.974717",
    totalBuyUsd: "5.003076774860326", totalSellUsd: "8.970114328390911" });
  const result = view([token(), other], [position()], value => value === mint)!;
  assert.equal(result.tokens.has(usdc), false);
  assert.equal(result.summary.realizedPnlUsd, "-0.000635851583586926373261002720277");
  assert.equal(result.summary.unrealizedPnlUsd, "-0.013728565653060875626738997288978");
});

test("null is unavailable, not zero; an exact zero stays zero", () => {
  const result = view([token({ unrealizedPnlUsd: null, realizedPnlUsd: "0" })], [position()])!;
  assert.equal(result.tokens.get(mint)!.unrealizedPnlUsd, null);
  assert.equal(result.summary.realizedPnlUsd, "0");
  assert.equal(result.summary.unrealizedPnlUsd, null);
  assert.equal(result.summary.partial, true);
});

test("negative and zero values keep their sign and tone", () => {
  const result = view([token({ realizedPnlUsd: "-1.5", unrealizedPnlUsd: "0" })], [position()])!;
  assert.equal(result.summary.realizedPnlUsd, "-1.5");
  assert.equal(result.summary.unrealizedPnlUsd, "0");
  assert.equal(result.summary.partial, false);
  assert.equal(performanceTone("-1.5"), "negative");
  assert.equal(performanceTone("0"), "neutral");
  assert.equal(performanceTone("2.5"), "positive");
  assert.equal(performanceTone(null), "neutral");
});

test("a closed xStock contributes realized P&L without an open position row", () => {
  const closed = token({ unrealizedPnlUsd: null, realizedPnlUsd: "1.25",
    totalBuyTokenAmount: "0.01", totalSellTokenAmount: "0.01", totalBuyUsd: "3.5", totalSellUsd: "3.5",
    averageBuyPriceUsd: "350", averageSellPriceUsd: "350", totalBuyCount: 1, totalSellCount: 1 });
  const result = view([closed], [])!;
  assert.equal(result.summary.realizedPnlUsd, "1.25");
  assert.equal(result.summary.unrealizedPnlUsd, "0");
  assert.equal(result.summary.partial, false);
});

test("a transfer-in without cost basis withholds the affected metrics", () => {
  const transferred = token({ totalBuyCount: 0, totalBuyTokenAmount: "0", totalBuyUsd: "0", averageBuyPriceUsd: "0",
    totalSellCount: 0, totalSellTokenAmount: "0", totalSellUsd: "0", averageSellPriceUsd: "0",
    realizedPnlUsd: "0", unrealizedPnlUsd: null });
  const result = view([transferred], [position()])!;
  assert.equal(result.tokens.get(mint)!.reason, "transferred");
  assert.equal(result.tokens.get(mint)!.averageBuyPriceUsd, null);
  assert.equal(result.summary.realizedPnlUsd, null);
  assert.equal(result.summary.unrealizedPnlUsd, null);
  assert.equal(result.summary.partial, true);
});

test("a traded balance that differs from the on-chain holding withholds P&L", () => {
  const result = view([token()], [position({ baseAmount: "0.002", rawAmount: "200000", uiAmount: "0.002" })])!;
  assert.equal(result.tokens.get(mint)!.reason, "transferred");
  assert.equal(result.summary.realizedPnlUsd, null);
  assert.equal(result.summary.unrealizedPnlUsd, null);
});

test("a closed transferred token withholds realized but not the known-zero unrealized total", () => {
  const closed = token({ totalBuyCount: 0, totalBuyTokenAmount: "0", totalBuyUsd: "0", averageBuyPriceUsd: "0",
    totalSellCount: 2, totalSellTokenAmount: "0.01", totalSellUsd: "3.5", averageSellPriceUsd: "350",
    realizedPnlUsd: "3.5", unrealizedPnlUsd: null });
  const result = view([closed], [])!;
  assert.equal(result.tokens.get(mint)!.reason, "transferred");
  assert.equal(result.summary.realizedPnlUsd, null);
  assert.equal(result.summary.unrealizedPnlUsd, "0");
  assert.equal(result.summary.partial, true);
});

test("a holding with no provider row keeps unrealized and realized unproven", () => {
  const result = view([], [position()])!;
  assert.equal(result.tokens.get(mint)!.reason, "missing");
  assert.equal(result.summary.realizedPnlUsd, null);
  assert.equal(result.summary.unrealizedPnlUsd, null);
  assert.equal(result.summary.partial, true);
});

test("a scaled multiplier normalizes average buy into displayed units without rescaling USD P&L", () => {
  const bought = token({ totalBuyCount: 1, totalSellCount: 0, totalBuyTokenAmount: "0.01", totalBuyUsd: "3.5",
    averageBuyPriceUsd: "350", totalSellTokenAmount: "0", totalSellUsd: "0", averageSellPriceUsd: "0",
    unrealizedPnlUsd: "0.5", realizedPnlUsd: "0" });
  const result = view([bought], [position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.02", multiplier: 2, scaled: true })])!;
  const row = result.tokens.get(mint)!;
  assert.equal(row.averageBuyPriceUsd, "175");
  assert.equal(row.unrealizedPnlUsd, "0.5");
  assert.equal(row.realizedPnlUsd, "0");
  assert.equal(result.summary.unrealizedPnlUsd, "0.5");
});

test("a multiplier in exponent notation is expanded before conversion", () => {
  const bought = token({ totalBuyCount: 1, totalSellCount: 0, totalBuyTokenAmount: "0.01", totalBuyUsd: "3.5",
    averageBuyPriceUsd: "350", totalSellTokenAmount: "0", totalSellUsd: "0", averageSellPriceUsd: "0",
    unrealizedPnlUsd: "0", realizedPnlUsd: "0" });
  const result = view([bought], [position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.000000001", multiplier: 1e-7, scaled: true })])!;
  assert.equal(result.tokens.get(mint)!.averageBuyPriceUsd, "3500000000");
});

test("expired multiplier evidence withholds the converted average but keeps USD P&L", () => {
  const bought = token({ totalBuyCount: 1, totalSellCount: 0, totalBuyTokenAmount: "0.01", totalBuyUsd: "3.5",
    averageBuyPriceUsd: "350", totalSellTokenAmount: "0", totalSellUsd: "0", averageSellPriceUsd: "0",
    unrealizedPnlUsd: "0.5", realizedPnlUsd: "0" });
  const scaled = position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.02", multiplier: 2,
    scaled: true, quantityValidUntil: 2_000, multiplierChangeAt: 5_000 });
  const at = (now: number, target = scaled) => view([bought], [target], undefined, true, true, now)!;
  assert.equal(at(1_999).tokens.get(mint)!.averageBuyPriceUsd, "175");
  assert.equal(at(1_999).tokens.get(mint)!.unrealizedPnlUsd, "0.5");
  for (const now of [2_000, 5_000]) {
    assert.equal(at(now).tokens.get(mint)!.averageBuyPriceUsd, null);
    assert.equal(at(now).tokens.get(mint)!.unrealizedPnlUsd, "0.5");
    assert.equal(at(now).summary.unrealizedPnlUsd, "0.5");
  }
  // The scheduled multiplier change is guarded independently of mint-evidence expiry.
  const scheduled = { ...scaled, quantityValidUntil: 10_000 };
  assert.equal(at(4_999, scheduled).tokens.get(mint)!.averageBuyPriceUsd, "175");
  assert.equal(at(5_000, scheduled).tokens.get(mint)!.averageBuyPriceUsd, null);
  assert.equal(at(5_000, scheduled).tokens.get(mint)!.unrealizedPnlUsd, "0.5");
  // No conversion is applied to an unscaled position, so no multiplier guard is needed.
  const plain = position({ baseAmount: "0.01", rawAmount: "1000000", uiAmount: "0.01", multiplier: 1, scaled: false, quantityValidUntil: 1_000 });
  assert.equal(at(2_000, plain).tokens.get(mint)!.averageBuyPriceUsd, "350");
});

test("a scaled holding with sells keeps USD P&L and withholds the all-history average", () => {
  const result = view([token()], [position({ multiplier: 2, scaled: true, uiAmount: "0.00570772" })])!;
  const row = result.tokens.get(mint)!;
  assert.equal(row.averageBuyPriceUsd, null);
  assert.equal(row.unrealizedPnlUsd, "-0.013728565653060875626738997288978");
  assert.equal(row.realizedPnlUsd, "-0.000635851583586926373261002720277");
  assert.equal(result.summary.realizedPnlUsd, "-0.000635851583586926373261002720277");
  assert.equal(result.summary.unrealizedPnlUsd, "-0.013728565653060875626738997288978");
});

test("inconsistent provider averages or decimals are withheld", () => {
  assert.equal(view([token({ averageBuyPriceUsd: "1" })], [position()])!.tokens.get(mint)!.reason, "inconsistent");
  assert.equal(view([token({ averageSellPriceUsd: "1" })], [position()])!.tokens.get(mint)!.reason, "inconsistent");
  assert.equal(view([token()], [position({ decimals: 6 })])!.tokens.get(mint)!.reason, "inconsistent");
});

test("a zero-cost sell history cannot present realized P&L", () => {
  const zeroCost = token({ totalBuyCount: 0, totalBuyTokenAmount: "0", totalBuyUsd: "0", averageBuyPriceUsd: "0" });
  const result = view([zeroCost], [position({ baseAmount: "0.003", uiAmount: "0.003", rawAmount: "300000" })])!;
  assert.equal(result.tokens.get(mint)!.realizedPnlUsd, null);
  assert.equal(result.summary.realizedPnlUsd, null);
});

test("incomplete xStock coverage withholds the summary but not verified rows", () => {
  const result = view([token()], [position()], undefined, false)!;
  assert.equal(result.tokens.get(mint)!.unrealizedPnlUsd, "-0.013728565653060875626738997288978");
  assert.equal(result.summary.realizedPnlUsd, null);
  assert.equal(result.summary.unrealizedPnlUsd, null);
  assert.equal(result.summary.partial, true);
});

test("unknown positions never present a zero summary as complete", () => {
  const result = view([token()], [], undefined, true, false)!;
  assert.equal(result.summary.realizedPnlUsd, null);
  assert.equal(result.summary.unrealizedPnlUsd, null);
  assert.equal(result.summary.partial, true);
});

test("last-good presentation marks a failed refetch stale and never fabricates data", () => {
  const stale = walletPerformancePresentation({ data: { retrievedAt: 1, tokens: [token()] }, failed: true, positions: [position()], positionsKnown: true });
  assert.equal(stale.stale, true);
  assert.equal(stale.view!.summary.unrealizedPnlUsd, "-0.013728565653060875626738997288978");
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
  assert.equal(aged.view!.summary.unrealizedPnlUsd, "-0.013728565653060875626738997288978");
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
  assert.equal(result.tokens.get(mint)!.reason, null);
  assert.equal(result.summary.unrealizedPnlUsd, "-0.025976458599301800364542600140637");
});

test("no snapshot or no xStock evidence yields no performance view", () => {
  assert.equal(walletPerformance(undefined, []), null);
  assert.equal(walletPerformance(snapshot([]), []), null);
});
