# Issue 219 — Research inside asset-detail tabs and the statement matrix

## Delivered

- The asset-detail research panel now presents **Chart | Company research | About** (Chart default; Company research only on the Mainnet/canary surface, as before). Identity, price, market info, order entry and Positions/History stay separate.
- **Company research** holds **Financials | Filings**, both reading one shared authenticated fundamentals response. The query is only requested when Research is visited, is reused across nested tabs, and is refetched when its cache is stale rather than being pinned forever.
- The overview and the statement matrix use the same explicit newest fiscal period; a metric without that period shows an explicit gap instead of an older substitute.
- One compact **Financial statement** selector (Income statement, Balance sheet, Cash flow, Profitability and growth) replaces the four disclosures and drives one selected table. The matrix keeps metric rows and fiscal-period columns newest first, with fiscal labels, exact period end dates, units, tabular numerals and clear gaps.
- Every evidenced value is a compact button that opens a native popover dialog with the payload value, status/formula, source concept, accession and a validated SEC Archives link, plus derived operands or explicit unavailable evidence. The evidence panel does not change row height or table width.
- Research tables scroll inside a labelled, focusable region at 320px. The metric column stays pinned, and the document itself does not overflow.
- Chart exact values and the metric definitions remain discoverable through the existing disclosures.

## Verification (2026-12-09)

| Check | Result |
| --- | --- |
| `npm run typecheck` | Passed |
| Focused `eslint` on the changed files | Passed, no findings |
| `node --test tests/research-detail-render.test.mjs tests/edgar/fundamentals-view.test.mts tests/edgar/filings-view.test.mts` | 13 tests passed |
| Production build of this branch in the isolated fixture | Passed |
| Browser checks against the built application (`browser-checks.json`) | Passed |

Focused render coverage includes the Filings pending/stale/unavailable/empty states, filtering, paging, canonical SEC links, the shared newest period for the overview and matrix, exact payload values, source provenance and the cache policy (stale-time refetching is not disabled).

## Browser fixture

The screenshots and `browser-checks.json` come from the real `app/broker` components in a production build of this branch, not from mocked CSS:

- A disposable local PostgreSQL cluster with migration `0009_edgar_snapshots.sql`, seeded from the committed normalization fixtures for AAPL, CRWD and NVDA. A verified ETF mapping (SPYx) and an unmapped stock (ABBVx) exercise the unsupported and unavailable states.
- A synthetic, non-secret Privy session verified by the application server. No live account, wallet, provider or market request was used.
- The fixture build ran from a temporary copy of the branch with the Mainnet canary runtime instrumentation hook replaced by a no-op, because that hook requires the protected RPC/Privy/journal boundary. The Research UI code, CSS and the production build path are unchanged; no application file contains a test bypass.
- Orca's embedded browser at 1440×900 and 320×844.

## Observed results

- Cold load: zero fundamentals requests before Research is opened, one after.
- Overview: `Revenue $478.83B` equals the FY2026 matrix cell, and the period line reads `FY2026`.
- The statement selector swaps one table in place; nested Financials/Filings and quick Chart↔Research switches reuse the response (request count stays 1).
- Evidence dialog: `role="dialog"`, exact payload `478834000000 USD`, accession `0000320193-26-000026`, validated `sec.gov/Archives/.../aapl-20260926.htm` link; row height stays 56px and table width is unchanged.
- The chart is unmounted on Research and remounts as a new node on return.
- Asset changes fetch only the selected asset (`/api/assets/nvdax/fundamentals`, `/api/assets/crwdx/fundamentals`) and render different values.
- Filings: 25 rows, Load more, canonical SEC links, no extra fundamentals request.
- 320px: document width equals the viewport (320), the table region is 256px wide with 779px of content, `tabIndex=0`, `role="region"`, `overflow-x: auto`; the pinned metric column stays aligned while the matrix scrolls; the evidence sheet is 296px wide inside the viewport.
- SPYx renders the explicit “only available for operating companies with US GAAP filings” state; ABBVx renders “Financials are unavailable.” with Retry.

## Screenshots

- `research-financials-desktop-1440.png` — statement selector and period-column matrix, newest first.
- `research-evidence-desktop-1440.png` — overview period, compact value trigger and provenance dialog.
- `research-filings-desktop-1440.png` — Filings table and filters.
- `research-crwdx-1440.png`, `research-spyx-1440.png`, `research-abbvx-1440.png` — populated, unsupported ETF and unmapped stock states.
- `research-financials-320.png`, `research-financials-scrolled-320.png` — independent horizontal scrolling and the pinned metric column at 320px.
- `research-evidence-320.png` — compact evidence sheet at 320px.

## Limitations

- This is synthetic deterministic evidence, not a live Owner session in the protected Mainnet Preview. Issues #207 and #208 and the Owner preview acceptance remain open.
- TradingView supplies external chart content; only the chart mount/remount lifecycle was checked, not provider content.
- No trade, signature, funds movement, provider configuration or database schema change was performed.
