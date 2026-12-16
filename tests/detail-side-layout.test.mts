import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { detailSideMode, detailSideMinimumMarketHeight } from "../app/broker/detail-side-layout.mts";

test("stacked layout leaves the ticket in its normal document flow", () => {
  assert.equal(detailSideMode({ sideLayout: false, available: 800, ticketHeight: 400, marketHeight: 200 }), "none");
});

test("the whole column sticks only when both panels fit", () => {
  assert.equal(detailSideMode({ sideLayout: true, available: 800, ticketHeight: 400, marketHeight: 200 }), "column");
});

test("a fitting ticket stays pinned while Market info scrolls beside it", () => {
  assert.equal(detailSideMode({ sideLayout: true, available: 800, ticketHeight: 600, marketHeight: 250 }), "ticket");
});

test("Market info moves below when its remaining region would be unusable", () => {
  assert.equal(detailSideMode({ sideLayout: true, available: 800, ticketHeight: 700,
    marketHeight: detailSideMinimumMarketHeight }), "pinned");
});

test("a ticket taller than the viewport is pinned and scrolls, never dropped", () => {
  assert.equal(detailSideMode({ sideLayout: true, available: 500, ticketHeight: 900, marketHeight: 200 }), "pinned");
});

test("the shared side layout keeps the ticket reachable and Market info accessible", () => {
  const css = readFileSync(new URL("../app/broker/broker.css", import.meta.url), "utf8");
  assert.match(css, /\[data-sticky="pinned"\] > \.ds-ticket \{[^}]*overflow-y:auto/u);
  assert.match(css, /\[data-sticky="pinned"\] > \.ds-ticket\[data-ticket-kind="review"\] > \.ds-button \{[^}]*position:sticky/u);
  assert.match(css, /\.detail-market-below \{[^}]*grid-column:1 \/ -1/u);
  assert.match(css, /\.detail-quick-trade \{[^}]*position:fixed/u);
  assert.match(css, /@media \(max-width:900px\) \{\s*\.detail-quick-trade \{ bottom:calc\(64px/u);
  const research = readFileSync(new URL("../app/broker/research-detail.tsx", import.meta.url), "utf8");
  assert.match(research, /<DetailSide quickTrade=\{!mainnetReads\} ticket=\{mainnetReads/u);
  assert.doesNotMatch(research, /className="detail-side-column"/u);
  const ticket = readFileSync(new URL("../components/ui/InvestmentTicket.tsx", import.meta.url), "utf8");
  assert.match(ticket, /data-ticket-kind=\{props\.kind\}/u);
});
