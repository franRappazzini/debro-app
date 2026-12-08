# Asset Detail financials UI

Read-only company research for the underlying xStock security on Asset Detail. It never changes the market chart, Positions/History, trading, wallet, portfolio or authentication behavior, and it makes no SEC request: it reads the authenticated `GET /api/assets/{assetId}/fundamentals` contract from #206.

## Surface

`AssetFinancials` (`app/broker/asset-financials.tsx`) is a separate `Surface` below the existing market chart / activity area in the main column, on the Mainnet research page (`app/broker/research-detail.tsx`). It is independent of personal positions and execution. The surface renders only when `NEXT_PUBLIC_DEBRO_CANARY === "true"` (matching the existing activity surface); this is a UI gate, not a change to API availability or authorization.

- Company identity: SEC registrant legal name, ticker, verified exchange and CIK, with SEC EDGAR identified as the source.
- Period controls: Annual, Quarterly, TTM. Options without evidenced periods are disabled; a mode never borrows a different series.
- Compact overview: revenue, net income and net margin for the latest evidenced period, plus diluted EPS when evidenced, with the period label, retrieval freshness and an explicit stale state.
- Statement tables (collapsible): income statement, balance sheet (point-in-time), cash flow, and profitability/growth ratios. Rows are fiscal periods; cells use the compact #205 nodes and render `—` for missing, conflicted or noncomparable points. Values round for display only.
- Chart section: category selector (income statement, profitability and growth, cash flow, balance sheet) and metric selector, using only the chart-ready series. Bars use a zero baseline; line gaps are not connected; reduced motion is honored. The same values are available in a "View values" table. Chart axis labels use the exact period-end date (for example `Sep 26, 2026` or `TTM Sep 26, 2026`) because fiscal labels repeat within a year; table rows show the fiscal label plus the exact period-end date.
- The overview and all four statement tables omit metrics that are entirely missing or noncomparable in the selected mode (or show a concise empty state). Per-share diluted EPS is currently not evidenced by the normalization contract because split comparability is not established, so it is omitted rather than shown as a permanent gap. Narrow layouts scroll the category/metric pill horizontally instead of wrapping text inside a fixed-height control.
- Definitions disclose the PP&E-basis FCF method, margin bases, supported growth and annual/TTM-only returns. Balance-sheet values stay point-in-time in every mode.
- Source filings link to validated canonical SEC archive URLs from the read contract and to the SEC registrant filing index (CIK validated before URL construction).

States are independent: pending, stale, unavailable, unsupported (ETF/fund/unknown or non-operating profile), ambiguous registrant, empty history, and request error each render an honest message without fabricating values. A failed or unavailable EDGAR response does not affect the market chart, Positions/History, portfolio or trading.

The UI renders only the compact contract (`metadata`, `annual`, `quarterly`, `ttm`, `currentTtm`, deduplicated `nodes`); it does not reconstruct quarters, TTM, growth or ratios.

## Chart dependency decision

**Recharts 3.11.3**, pinned exactly in `package.json`.

| Check | Result |
| --- | --- |
| License | MIT |
| React/Next compatibility | peer `react`/`react-dom` support `^19`; installed React 19.3 and Next 16.4.6; production build passes |
| Peer `react-is` | satisfied in the installed tree |
| Dependency audit | `node scripts/security/audit.mjs` with the development exception still reports the same 12 approved Privy findings and no new high/critical finding |
| Bundle | isolated lazy chunk `1_yump33tk6tj.js`: **450 KB raw / 124 KB gzip** |
| Isolation | `app/broker/financial-chart.tsx` is imported only through `next/dynamic` from the Financials surface; Home, Portfolio, Discover, trading and the initial market chart do not import it |
| Loading | the chart mounts through an `IntersectionObserver` only as the section approaches the viewport, with a reserved 280 px placeholder to avoid layout shift |

Recharts supplies responsive axes, bars/lines, tooltips and an accessibility layer without a bespoke charting engine. The measured chunk is acceptable for one below-fold research surface, and it is not part of the initial Asset Detail/market-chart or non-research route payloads.

## Verification

- `tests/edgar/fundamentals-view.test.mts` — compact series resolution, metric units, fiscal labels, explicit gaps, unique chart labels and period-axis alignment across every fixture and mode.
- `npm run typecheck`, targeted `eslint`, `npm test` and `npm run build` pass.
- Chart code is lazy and viewport-gated; no new global provider or remote CDN.

## Remaining acceptance

Protected-Preview acceptance on AAPLx, a contrasting issuer (CRWDx negative earnings / NVDAx fiscal offset) plus an ETF and stale/error cases, with desktop/mobile (320 px) screenshots and the built implementation, depends on the #206 Owner-only migration (`0009_edgar_snapshots.sql`) and populated snapshots. Until then the surface honestly reports `storage_unavailable` / pending in environments without that data. No live-funds action is involved.
