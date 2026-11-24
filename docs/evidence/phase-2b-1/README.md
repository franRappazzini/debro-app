# Phase 2B.1 — navigation, search and Home

Status: awaiting Human Owner visual approval. PR remains draft; stages 2–4 begin after approval.

## Review

Run `npm run build` then `npm run start -- --port 3001`. Open `/design-preview`, the existing synthetic preview boundary. Its default screen is now Home; the unrelated `/` public placeholder is unchanged. This is synthetic public content with noindex/nofollow, not an authentication implementation.

| Viewport | Home | Empty-first search |
| --- | --- | --- |
| Desktop 1440 × 900 | [Screenshot](desktop.png) | [Screenshot](desktop-search.png) |
| Mobile 390 × 844 | [Screenshot](mobile.png) | [Screenshot](mobile-search.png) |
| Small mobile 320 × 740 | [Screenshot](small-mobile.png) | [Screenshot](small-mobile-search.png) |

The official horizontal wordmark is used as a navy CSS mask: original SVG sources remain byte-identical. Phase 2A palette, typography, spacing, 3px corners and i18n are extended. Holdings blend into the white page with horizontal separators. Desktop navigation is centered beneath the first header row; mobile has a full horizontal logo and fixed four-item bottom navigation. Notification, account, Watchlist and trading controls are disabled.

## Data and boundaries

The first slice has three issuer-verified identities: [Apple](https://assets.backed.fi/products/apple-xstock), [NVIDIA](https://assets.backed.fi/products/nvidia-xstock), and [Tesla](https://assets.backed.fi/products/tesla-xstock). Their issuer pages link to NASDAQ underlying symbols; [local source records](../../../public/demo-assets/sources.json) retain logo provenance. Logos are served locally. No xStocks API is called by this application or build.

Prices and quantities are deliberately fixed illustrative USD values, not historical or current market observations. Price changes remain null. No mint, ISIN, trading-hours or chart mapping is fabricated in this slice. Unknown valuation returns “Value unavailable”; an empty holdings array totals $0.00. Home totals all positions and displays at most five, sorted by value descending.

Discover, Portfolio and Asset Detail currently provide minimal connected destinations for navigation/search review, explicitly labeled as awaiting their next increment. Full tables, 25-asset pagination and categories are stage 2; full Asset Detail and independently verified TradingView integration are stage 3. The original Phase 2A explorer and fixtures remain available in source for incremental extension. No auth, wallet queries, session changes, transaction integration, deployment or dependencies are introduced.

## Verification

- Lint, strict typecheck, 24 unit tests, production build: pass.
- Dependency audit: zero vulnerabilities.
- Unit coverage: Home/default/asset navigation selection, disabled Watchlist route, empty-first search, ticker/name/underlying matching, holdings sorting/immutability, true zero versus missing/invalid valuations, catalog completeness and official SVG hashes.
- Repeatable production browser smoke check: `node scripts/check-broker-browser.mjs <Orca browserPageId>` on Home. Covers three viewport sizes, horizontal overflow, disabled global controls, bottom navigation position, modal geometry, empty results, initial focus, Tab containment, Escape, focus restoration and page scroll restoration. Results: [browser-checks.json](browser-checks.json).
- Additional browser checks: name/underlying search, no-results feedback, selected search result navigation, no active navigation on Asset Detail, disabled Buy/Sell and Back to Home.
- Route skeleton and retryable error boundaries are provided; synchronous fixtures do not add artificial loading delays. Empty holdings and unknown valuation render through the reusable summary.

These checks use Orca's desktop browser with mobile viewport emulation. Physical iOS/Android keyboards and assistive technologies have not been tested; dynamic viewport sizing, safe-area spacing and a native modal with explicit keyboard containment are implemented. Expanded chart behavior is outside this PR.

Approval requested: header/logo scale, Home composition and density, mobile navigation, and desktop/mobile search modal sizing. The remaining phase is intentionally paused at the user's first visual approval gate.
