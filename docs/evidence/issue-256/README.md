# Issue #256 — portfolio valuation during idle sessions and automatic market refresh

- Issue: [#256](https://github.com/franRappazzini/debro-app/issues/256)
- Target: `gecko-mainnet`
- Branch: `issue-256-portfolio-valuation-refresh`
- Scope: client refresh scheduling, display retention and presentation. No trading, ledger, schema, credential, infrastructure or authorization change.

## Verified runtime path

The Mainnet portfolio is read through the canary RPC reader (`createPortfolioReader` in `lib/portfolio/holdings.mts`). That reader never sets `Position.indicativePriceUsd`/`indicativeValueUsd`; only the separate CoinGecko wallet reader does. Every Mainnet holding valuation therefore depends on the shared CoinGecko market query, and all of the following combined to blank the UI:

1. `marketDataOptions` had no refresh interval, and `MarketDataClock` only advanced a local display clock. After 60s the price was stale; after 15 minutes `marketAtElapsed` removed it.
2. `compatibleMarketValuation` accepted only `priceFreshness === "fresh"` (or fresh on-chain statistics), so a merely aged observation stopped valuing a position even while the market cache still held a compatible price.
3. `WalletSession` derived the selected address from association freshness. When the 110s association refresh paused in a hidden tab, the portfolio query key changed, the snapshot was hidden, and the enabled query switched off.
4. The shared portfolio query was owned by `WalletSession` with a five-minute `staleTime` and no interval, focus or reconnect refetch; `usePortfolio` observes it with `enabled: false`.
5. The trading ticket's verified balance query had no focus/reconnect refresh and did not re-read an expired balance when the ticket was entered.

## Implementation

- **One market refresh owner** (`MarketDataClock` + `lib/data/refresh-loop.mts`): a single foreground loop for the shared catalog while any enabled market consumer exists (catalog or targeted asset observation). It refreshes at the 60s price TTL, never in a hidden document, backs off exponentially on failure (60s → 5min cap), honours `Retry-After`, joins in-flight requests instead of cancelling them, and resets its backoff after an external success. No per-component or per-asset timers and no new infrastructure.
- **Selected-wallet refresh** (`portfolioRefreshOptions` in `lib/data/portfolio.mts`, owned by the single `WalletSession` query): Mainnet refreshes at 270s, before the five-minute display boundary, only in the foreground, with focus and reconnect refetch when stale. Devnet keeps its existing cadence. The existing `Retry-After` deadline in the query function is unchanged.
- **Association does not discard reads** (`app/broker/wallet-session.tsx`): the selected address and last snapshot stay displayed while association is being revalidated. Every action (select, copy, deposit, withdraw) still requires a fresh association and the server re-verifies wallet ownership on each portfolio request. The wallet panel reports `stale` instead of disappearing.
- **Honest last-known valuation** (`lib/portfolio/view.mts`, `app/broker/portfolio-query.tsx`): compatible but aged observations now produce a valuation marked `stale` instead of `null`. Exact asset identity, mint, network, verification, unit, multiplier and supply/FDV checks are unchanged. The market panels keep their 15-minute retention; valuation display reads the same observation with a 24-hour display retention and shows a compact `Last known valuation · Market data by CoinGecko · <time> UTC` in Data status. No normal-state banner. Values are always recomputed from the current RPC quantities, so changed holdings are never represented by an old total; a multiplier change still expires the valuation.
- **Manual Invested assets refresh** now coordinates both required datasets: the wallet snapshot and the shared market observation.
- **Ticket balance** (`app/broker/investment-order.tsx`): the existing verified balance endpoint is re-read once on ticket entry when the cached evidence is absent or expired, and on focus/reconnect when stale. The order path still revalidates expiry and association before any request; no stale balance can authorize an order and no execution logic changed.

## Review follow-ups

Two independent exact-head reviews found no blockers; every material finding was resolved:

- First review: the last-known total is also shown as a compact visible line next to Invested assets (`Last known valuation · <time> UTC`), not only inside the collapsed Data status; Portfolio price and value cells and Home/asset-activity values carry an assistive-technology last-known marker. No banner is added in the normal state. Ticket-entry balance re-read is gated by the same canary flag as the query, so Devnet never issues the Mainnet balance request. A fresh on-chain quote now wins over a stale individual price, and the valuation returns the timestamp and basis of the dataset actually used. The refresh owner no longer keeps an idle timer when hidden or without consumers (it wakes on visibility/focus/observer events) and bounds one attempt with a 30s timeout.
- Second review: the wake subscription now also handles `observerOptionsUpdated`, so an already mounted observer flipping `enabled` false→true cannot leave the loop dormant. A timed-out attempt cancels the underlying shared query instead of only abandoning the promise. The Mainnet no-wallet query gate is Mainnet-scoped so Devnet portfolio reads are not coupled to association success. The 24h change is only claimed as the same basis when the valuation itself came from the individual market price.

The provider-budget script injects its fixture-only credential and fails if it measures zero calls, so it reproduces standalone. The market route's adapter intentionally serves cached data during a CoinGecko cooldown, so a provider 429 normally appears as a 200 with stale data rather than an HTTP 429; the client loop still honours any explicit `429`/`Retry-After` and backs off on `503`.

`docs/brain/PRODUCT_DESIGN.md` still records that stale valuations show an unavailable state and withhold the total. This change intentionally shows a labelled last-known total per the issue, so that Owner-governed Brain policy needs a separate Owner-approved update; this PR does not edit Brain policy.

## Provider budget (measured)

`scripts/measure-256-market-budget.mjs` replays 60s foreground catalog refreshes through the real adapter cache with an injected clock (no live service):

| Window | Provider calls |
| --- | --- |
| Cold request | 9 |
| Each 60s refresh while price cache is warm | 3 |
| Every fifth refresh (statistics TTL) | 9 |
| 15 minutes of continuous 60s refreshes | 72 |

That is ~4.8 provider calls/minute for the full catalog, versus the pre-change on-demand pattern. The selected portfolio refreshes at most 20 times/hour; the existing 110s association cadence is unchanged. CoinGecko `429` cooldowns remain in the shared server client.

## Browser evidence

A temporary local route rendered the real Home and Portfolio Invested assets panels with synthetic presentation props (no wallet, credential or live service). It was captured with the Orca browser at 1440×900 and 390×844, then removed. `browser-checks.json` records the measured DOM: no horizontal overflow at either viewport, three panels showing `$578.23`, the no-evidence panel showing its honest unavailable dash, four last-known panels at both viewports with the compact visible note and the CoinGecko source, and no normal-state banner. PNGs are in this directory.

This proves layout and presentation at both viewports. It is not live Mainnet acceptance; real wallet data, Privy authentication and idle refresh behavior on the deployed Preview remain Owner-checkable.

## Verification (this worktree)

- `npm run lint` passed.
- `npm run typecheck` passed.
- `npm run build` passed.
- `npm test` passed on the follow-up head rebased onto `gecko-mainnet`: 844 tests, 807 passed, 37 skipped, 0 failed (the skips are pre-existing environment-dependent suites).

Added regression coverage: refresh-loop timing, visibility pause, in-flight joining, exponential backoff and cap, `Retry-After`, backoff reset, and stop; Mainnet-only portfolio refresh options; 15-minute market expiration versus 24-hour labelled valuation retention; stale individual and on-chain valuations with unchanged identity/unit/multiplier/supply checks; invested view total and allocation with last-known metadata; rendered last-known Data status; shared market refresh deduplication; ticket focus/reconnect and expired-balance re-read.

## Remaining acceptance

- Independent exact-head review of this high-risk change.
- Owner live acceptance on the authenticated gecko-mainnet Preview (idle >60s, >5min, >15min, offline/429 recovery, wallet switch/logout, settlement, ticket return).
- No real transaction or Mainnet signing was performed by the agent.
