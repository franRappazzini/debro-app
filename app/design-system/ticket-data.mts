import type { TicketUnit } from "./specimen-data.mts";

export type TicketSide = "buy" | "sell";
export type TicketReviewKey = "designSystem.ticket.reviewBuy" | "designSystem.ticket.reviewSell";
export type TicketAmountLabelKey = "designSystem.ticket.amountLabelUsd" | "designSystem.ticket.amountLabelUnits";

export function ticketDenomination(unit: TicketUnit, usd: string, symbol: string): string {
  return unit === "units" ? symbol : usd;
}

export function ticketAmountLabelKey(unit: TicketUnit): TicketAmountLabelKey {
  return unit === "units" ? "designSystem.ticket.amountLabelUnits" : "designSystem.ticket.amountLabelUsd";
}

export function ticketReviewKey(side: TicketSide): TicketReviewKey {
  return side === "buy" ? "designSystem.ticket.reviewBuy" : "designSystem.ticket.reviewSell";
}
