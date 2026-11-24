# Phase 2B.2 — shared financial tables

The Human Owner approved stage 1 in chat; PR #22 merged into development before this slice began.

Discover and Portfolio now use one financial table component with the same typography, horizontal separators, sort controls, row navigation and mobile sticky Asset column. Tables blend into the white page. Portfolio exposes all five columns at every width and defaults to Market Value descending, without tabs or pagination.

Discover includes 30 locally snapshotted issuer identities, with Stocks and ETFs. Search and category filtering run before sorting and fixed 25-item pagination. Its query, category, sort and page are encoded in the URL; native history integration preserves them on Back and reload. Null values remain unavailable and sort last in both directions. Quotes and holdings remain deterministic demonstration values; price changes have no verified source and remain null.

[Identity/logo source records](../../../public/demo-assets/sources.json) link each asset to its issuer page and underlying TradingView reference. The app makes no metadata API, wallet or execution requests. Market identifies the underlying exchange, not an available DeBro trading venue. The future portfolio scope explicitly includes verified compatible wallet holdings acquired outside DeBro.

## Evidence

| Screen | Desktop | Mobile | 320px | 320px after horizontal scroll |
| --- | --- | --- | --- | --- |
| Discover | [Capture](discover-desktop.png) | [Capture](discover-390.png) | [Capture](discover-320.png) | [Capture](discover-320-scrolled.png) |
| Portfolio | [Capture](portfolio-desktop.png) | [Capture](portfolio-390.png) | [Capture](portfolio-320.png) | [Capture](portfolio-320-scrolled.png) |

- Lint, typecheck, 29 tests, production build, zero-vulnerability dependency audit: pass.
- Focused unit tests cover all-dataset filtering/search, 25+5 pagination, column sorting, null placement, immutability, default Portfolio ordering, and URL-state roundtrips/invalid-state handling.
- `node scripts/check-financial-tables-browser.mjs <Orca browserPageId>` passes against a production build on port 3001. It checks real table filters, search/no-results/reset, sort toggles, pagination and row-to-detail-to-Back URL restoration. Both tables are checked at 390 and 320px for all five columns, fixed Asset position while horizontally scrolling, and no page overflow. [Results](browser-checks.json).
- Screenshots reviewed at desktop and mobile widths. The compact fixed Asset column leaves other columns horizontally scrollable; names truncate visually while the full name remains in accessible link text.

Full Asset Detail, verified chart mappings/TradingView and technical metadata are the next independent slice. No auth, sessions, live portfolio accounting, trades, deployments, CI or governance changes are included.
