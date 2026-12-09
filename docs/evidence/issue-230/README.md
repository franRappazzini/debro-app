# Issue 230 — Mobile Research table overflow and usable financial column width

## Delivered

- Fixed the real page-overflow bug: the chart exact-values disclosure (`.ds-disclosure` inside `.detail-financials__chartSection`) widened the whole mobile layout viewport instead of scrolling locally.
- Compacted the mobile Research matrix: the pinned metric column is capped and wraps naturally, period cells use less padding, and the nested Research Surface recovers padding for the data.
- Reset the local table scroll when the statement, period mode or chart metric changes, so a new table never opens at a stale horizontal position.
- Kept desktop presentation unchanged and did not add an expand/full-screen mode (see below).

## Root cause

`.detail-financials__chartSection` is a column flex container that also had `flex-wrap: wrap` (from a rule shared with the row-oriented controls). In a wrapping column flex container the line is sized to the item's max-content width, so the `<details>` grew to its table's full width (497px at 320px) and the document/layout viewport expanded with it. `min-width: 0` on the details did not help; only removing wrapping for this column container did. The same disclosure table now stays inside the panel and scrolls in its own `overflow-x: auto` region.

The pinned metric column was a separate usability problem: with `white-space: nowrap` and auto table layout, one long metric label made the first column 446px wide at 320px, wider than the 256px scroll area, so no period value was ever visible beside it.

## Compact layout

- `.detail-financials__chartSection` is `flex-wrap: nowrap` (the controls keep wrapping).
- Under `@container detail (max-width: 600px)`:
  - Research Surface padding drops from 16px to 12px.
  - Table cells use 8px inline padding and a 96px period minimum.
  - The metric label is an inline-block capped at `min(38vw, 144px)` with normal wrapping and `overflow-wrap: break-word`; exact dates, units, values and evidence dialogs are unchanged.
- `StatementTable` is keyed by active statement + period mode (and by metric + mode for chart values), which resets the local scroll on change.

At 320px the metric column is 138px and each period column 99px inside a 264px region: one complete period value is readable beside its metric, and every further period is reachable by scrolling the region. At 375/390/430 the metric column is 159/160/160px, so more than one period is visible.

## Why no expand mode

The compact inline layout already satisfies the goal: one full period is readable beside the metric at 320px, the document width stays equal to the viewport, and every period remains accessible through the labelled, focusable local scroll region. Adding a dialog/sheet would add focus, safe-area and exit complexity without solving anything the compact layout does not.

## Browser evidence

The screenshots and JSON files come from the real `app/broker` components in a production build, not mocked CSS:

- A temporary copy of this branch with the protected Mainnet canary runtime instrumentation hook replaced by a no-op (the hook needs the protected RPC/Privy/journal boundary). The Research UI code, CSS and production build path are unchanged; no application file contains a test bypass.
- A synthetic, non-secret Privy session verified by the application server.
- The authenticated fundamentals API served by the real EDGAR snapshot reader against the enrolled gecko-mainnet database, read-only. No ingestion, write or SEC request was triggered.
- Orca's embedded browser at 320/375/390/430×844 and 1440×900.

| Measurement (JPMx, Quarterly) | Before | After |
| --- | --- | --- |
| 320px table region / table width | 256 / 806 | 264 / 434 |
| 320px pinned metric column | 446 | 138 |
| 320px period column | 120 | 99 |
| 375px metric column | 446 | 159 |
| 390px metric column | 446 | 160 |
| 430px metric column | 446 | 160 |
| Document width at 320px with chart values open | 529 | 320 |
| Local scroll after switching statement | 250 (stale) | 0 (reset) |
| Filings region / table at 320px | 256 / 541 | 264 / 493 |
| Desktop 1440px metric column | 225 | 225 |

`browser-checks.json` records the scripted assertions: no page overflow at every width, the table scrolls locally, the metric column stays pinned while scrolling, one full period fits beside it, statement/mode switches reset the scroll, the evidence sheet is 296px inside a 320px viewport, filings scroll locally, another asset mounts cleanly, and the desktop metric column is not capped.

## Verification (2026-12-09)

| Check | Result |
| --- | --- |
| `npm test` | 600 tests: 583 passed, 17 skipped, 0 failed |
| `npm run typecheck` | Passed |
| `npm run lint` | Passed |
| `node --test tests/research-detail-render.test.mjs` | 6 passed |
| Production build of this branch in the isolated fixture | Passed |
| `node scripts/check-research-responsive-browser.mjs <page>` | Passed |

## Screenshots

- `before-320-metric-column.png` / `research-320.png` — the pinned metric column before (fills the whole region, no period visible) and after (compact wrapped metric with a full period).
- `before-320-chart-values-open.png` / `research-320-chart-values.png` — the chart values disclosure before (widens the page) and after (local scroll).
- `research-320-evidence.png` — evidence sheet inside the 320px viewport.
- `research-320-filings.png` and `before-320-filings.png` — filings table at 320px.
- `research-1440.png` / `before-1440-research.png` — desktop presentation.

## Limitations

- This is deterministic fixture evidence with a synthetic session, not an Owner live session in the protected Mainnet Preview; Owner preview acceptance remains separate.
- TradingView supplies external chart content; only the Research tables were in scope.
- No trade, signature, funds movement, provider configuration or database schema change was performed.
