/** Pure broker-form logic shared by the trading panel and its offline tests. */

import { MAX_TRADE_ATOMS, type DirectIntent, type Side } from "./trading-intent.mts";
import type { DirectOrderDTO } from "./types.mts";
import {
  pricePerLotAtomsToPerStock, pricePerStockToPerLotAtoms,
  stockAmountToLots, totalFromAtoms, type MarketUnits,
} from "./trading-units.mts";

export type SortedBook = {
  readonly asks: readonly DirectOrderDTO[];
  readonly bids: readonly DirectOrderDTO[];
  readonly spread: string | null;
};

/** Asks rise from the best (lowest) sell price; bids fall from the best (highest) buy price. */
export function sortBook(orders: readonly DirectOrderDTO[], units: MarketUnits | null): SortedBook {
  const asks = orders.filter(order => order.side === "ask")
    .sort((a, b) => Number(BigInt(a.price) - BigInt(b.price)));
  const bids = orders.filter(order => order.side === "bid")
    .sort((a, b) => Number(BigInt(b.price) - BigInt(a.price)));
  const bestAsk = asks[0];
  const bestBid = bids[0];
  const difference = bestAsk && bestBid ? BigInt(bestAsk.price) - BigInt(bestBid.price) : null;
  const magnitude = units && difference !== null && difference !== BigInt(0)
    ? pricePerLotAtomsToPerStock(difference < BigInt(0) ? -difference : difference, units) : null;
  const spread = difference === BigInt(0) && units ? "0"
    : magnitude !== null && difference !== null && difference < BigInt(0) ? `-${magnitude}` : magnitude;
  return { asks, bids, spread };
}

/** Selecting an ask prepares a buy; selecting a bid prepares a sell. */
export function fillSide(orderSide: Side): Side {
  return orderSide === "ask" ? "bid" : "ask";
}

/** Exact values shown when a row is selected. */
export function selectionValues(order: DirectOrderDTO, units: MarketUnits | null) {
  return {
    side: fillSide(order.side),
    price: units ? pricePerLotAtomsToPerStock(order.price, units) : null,
    amount: units ? order.remainingBase : null,
  };
}

/** Greatest whole-lot quantity within the per-asset limits of one order or fill. */
export function maximumOrderLots(priceAtoms: bigint, market: MarketUnits) {
  const byBase = MAX_TRADE_ATOMS / BigInt(market.baseLotSize);
  const byQuote = MAX_TRADE_ATOMS / priceAtoms;
  return byBase < byQuote ? byBase : byQuote;
}

/**
 * A fill always pins the exact on-chain order identity and price. The selected
 * price is never re-derived from rounded display text. The protocol side stays
 * the order's side; `fillSide` is only the user-facing Buy/Sell action.
 */
export function fillIntent(order: DirectOrderDTO, lots: bigint): DirectIntent {
  return { operation: "fill", order: order.address, side: order.side,
    price: order.price, lots: String(lots) };
}

export type FormIntent = { intent: DirectIntent; priceAtoms: bigint; lots: bigint; total: string } |
  { error: "invalid-price" | "invalid-amount" | "invalid-tick" };

/** Convert a new limit order from displayed units into exact protocol integers. */
export function createIntent(side: Side, price: string, amount: string, units: MarketUnits | null): FormIntent {
  if (!units) return { error: "invalid-price" };
  const priceAtoms = pricePerStockToPerLotAtoms(price, units);
  if (priceAtoms === null) return { error: "invalid-price" };
  if (priceAtoms % BigInt(units.priceTick) !== BigInt(0)) return { error: "invalid-tick" };
  const lots = stockAmountToLots(amount, units);
  if (lots === null) return { error: "invalid-amount" };
  return {
    intent: { operation: "create", side, price: String(priceAtoms), lots: String(lots) },
    priceAtoms, lots, total: totalFromAtoms(priceAtoms, lots, units),
  };
}

/** The user-facing Buy/Sell side for the current form and any selected order. */
export function userActionSide(selectedSide: Side | null | undefined, formSide: Side): Side {
  return selectedSide ? fillSide(selectedSide) : formSide;
}

/** The user-facing side of a trade intent (protocol fill side is reversed). */
export function intentActionSide(intent: DirectIntent): Side | null {
  if (intent.operation === "create") return intent.side;
  if (intent.operation === "fill") return fillSide(intent.side);
  return null;
}

export type ReviewLabelKey = "direct.form.reviewBuy" | "direct.form.reviewSell";

export function reviewLabelKey(side: Side): ReviewLabelKey {
  return side === "bid" ? "direct.form.reviewBuy" : "direct.form.reviewSell";
}

/** Copy feedback is only visible for the wallet that produced it. */
export function visibleCopyFeedback<T>(feedback: { address: string; state: T } | null, address: string): T | null {
  return feedback?.address === address ? feedback.state : null;
}

/**
 * Only a real, server-reserved trade may be authorized. An informational
 * preview (simulated while trading is inactive) must never expose the button.
 */
export function canConfirmOrder(input: {
  trade: { readonly id: string; readonly status: string; readonly review: { readonly wallet: string } } | null;
  wallet: string;
  active: boolean;
  devnet: boolean;
  busy: boolean;
  uncertain: boolean;
  informationalPreview: boolean;
}): boolean {
  const { trade } = input;
  return Boolean(trade && trade.status === "prepared" && trade.id &&
    trade.review.wallet === input.wallet && input.active && input.devnet &&
    !input.busy && !input.uncertain && !input.informationalPreview);
}

/** Whether the user pays dSTOCK (and receives dUSDC) for this intent. */
export function reviewPaysBase(intent: DirectIntent): boolean {
  if (intent.operation === "create") return intent.side === "ask";
  if (intent.operation === "fill") return fillSide(intent.side) === "ask";
  return false;
}

/** Current displayed total for either a new order or a selected fill. */
export function displayedTotal(priceAtoms: bigint | null, lots: bigint | null, units: MarketUnits | null): string | null {
  return priceAtoms !== null && lots !== null && units ? totalFromAtoms(priceAtoms, lots, units) : null;
}
