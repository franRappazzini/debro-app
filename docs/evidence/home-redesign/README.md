# Home redesign — evidence

Reference milestones: [Design System Foundation](../design-system-foundation/README.md) (PR #115) and [Application Shell redesign](../application-shell-redesign/README.md) (PR #117).

- Base: `development` @ `1c67b908` (includes merged PR #115 and PR #117)
- Branch: `feat/home-redesign` (Draft PR, unmerged)
- Issue: #118
- Scope: Home composition only. No new financial functionality, queries, providers, routes or dependencies.

## What changed

The authenticated Home at `/design-preview` is now a composition of focused presentational components. All data still comes from the existing session-owned queries (`portfolioOptions`, `catalogOptions`, indicative reference prices); the components receive typed props and hold no provider or financial logic.

| Component | Responsibility |
| --- | --- |
| `app/design-preview/home-overview.tsx` | Binds the existing portfolio/catalog/price queries to the presentational Home. |
| `home/home-layout.tsx` | Compact `Home` heading + `Your investment overview` subtitle and the content-aware two-column grid. |
| `home/invested-assets-panel.tsx` | Invested assets label, USD value, checked timestamp and optional allocation. |
| `home/allocation-bar.tsx` | Thin 8px segmented allocation bar with a labelled legend (never colour-only). |
| `home/positions-panel.tsx` | `Your positions` header + `View portfolio`, up to five real rows, empty/unavailable states. |
| `home/market-panel.tsx` | `Explore the market` + `Stocks and ETFs`, up to four verified assets, footer and broken/stale states. |
| `home/asset-row.tsx` | Compact navigable row shared by positions and market. |
| `home/home-view.mts` | Pure state mapping, allocation gating and deterministic market selection. |
| `app/design-preview/sorting.mts` | Existing deterministic row sorting extracted from `table-data.mts` so Home can reuse it without importing demo fixtures. |

`app/design-preview/holdings-summary.tsx` (the previous single-column Home summary) was removed; the page now renders `HomeOverview`.

## Design system usage

- Consumes semantic `--ds-*` tokens only. New styles live in `app/design-preview/home.css`, which contains no raw colors (asserted by a render test).
- Two new desaturated categorical tokens were added to `app/globals.css` for the allocation bar: `--ds-color-category-stock` (`#4A6A5D`) and `--ds-color-category-etf` (`#5B6480`), with the dark-foundation values `#7FA895` / `#9AA3C0`. The legend carries the category names and percentages, so allocation never depends on colour.
- Panels use the shared `Surface` (primary, 12px radius), the legacy panel padding is reduced to 16px inside the Home sheet, and financial values use tabular numerals via the shared `FinancialText` (headline 40px desktop / 32px mobile, weight 500). Buttons use the approved pill `Button`.
- Light remains the only active theme; the dark-theme token architecture is preserved without enabling dark mode.

## Layout contract (verified)

- Content-aware: the two-column grid is driven by a CSS container query on the Home content width (`@container home (min-width: 880px)`), so expanding or collapsing the sidebar reflows the page without a viewport breakpoint or a remount.
- Two columns ≈65 / 35 with a 12px gap, both top-aligned (`align-items: start`), natural content-driven heights.
- One column below the container threshold, in DOM order: heading → Invested assets → Your positions → Explore the market.
- Results per width (populated state):

| Width | Columns | Main / aside | Notes |
| --- | --- | --- | --- |
| 1920 | 2 | 1063 / 572 px | Full shell, 24px gutter |
| 1440 | 2 | 763 / 411 px | Expanded rail |
| 1280 | 2 | 763 / 411 px | Expanded rail |
| 1024 | 2 | 586 / 315 px | Compact rail (64px) |
| 768 | 1 | — | Stacked, 16px gutter |
| 390 | 1 | — | Stacked, 16px gutter |
| 320 | 1 | — | Stacked, values readable, no clipping |

Document-level horizontal overflow was checked at every width and none was found. On mobile the last panel clears the fixed 64px bottom navigation when scrolled to the end.

## Financial correctness (verified)

| State | Invested assets | Your positions | Evidence |
| --- | --- | --- | --- |
| Confirmed empty holdings | `$0.00` + checked timestamp, no allocation | Approved empty copy + `Explore assets` → Discover | `home-*-320..1920` |
| Complete positive holdings | Total + stocks/ETFs allocation bar and legend | Up to 5 rows, quantity + USD value, asset links | `home-populated-*` |
| Partial valuation (one unpriced holding) | `Invested value unavailable`, allocation omitted, partial note | All rows shown, unpriced row says `Value unavailable` | `home-partial-*` |
| Unavailable portfolio (RPC failure) | `Invested value unavailable` | `Your positions are unavailable` + retry guidance; never the empty state | `home-unavailable-*` |
| Catalog unavailable | — | — | Market panel shows `Market data unavailable` + Refresh; Discover link retained | `home-catalog-error-*` |
| Stale snapshot | Total withheld as unavailable | Real rows retained | Unit tests (`home-redesign.test.mts`) |

`Invested assets` is the value of supported holdings, not total equity or cash. A numeric total appears only when every position has a compatible indicative USD value; otherwise the panel shows an unavailable state rather than a partial subtotal. Scaled UI positions are valued as unavailable by the existing rules. These behaviours were not changed.

## Corrected during the milestone

| Area | Defect found in browser | Correction |
| --- | --- | --- |
| 1024px overflow | Market rows exceeded their column (grid/large-intrinsic width) because list items defaulted to `min-width: auto`. | `.home-list` uses `grid-template-columns: minmax(0, 1fr)` and `li { min-width: 0 }`; no overflow at any width. |

## Automated validation

| Gate | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | Pass |
| Typecheck | `npm run typecheck` | Pass |
| Unit + render tests | `npm test` | Pass — 169 (see `tests/home-redesign*.test.*`) |
| Production build | `npm run build` | Pass |
| Offline auth HTTP | `node scripts/check-auth-http.mjs` | Pass — 93 checks (Home private markers not leaked on denied requests) |
| Browser Home checks | `node scripts/capture-home-evidence.mjs <page> [mode]` | Pass — 60 checks across five modes, 0 failures |
| Dependency audit | `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs` | Unchanged approved temporary exception |
| Docs + whitespace | foundation validation, `git diff --check` | Pass |

### New focused tests

- `tests/home-redesign.test.mts` — invested/positions/market state mapping; confirmed-empty `$0.00`; complete positive total and allocation; partial/unavailable/stale handling; allocation omitted for unknown classifications, partial values and zero totals; positions limited to five, sorted by value; deterministic verified-only market selection; server-authorization and no-demo-fixture/no-provider-SDK source scope.
- `tests/home-redesign-render.test.mjs` — compact heading and single-column DOM order; `$0.00` only for confirmed absence; labelled allocation; partial total withheld; exact empty copy/CTA and Portfolio/Discover links; row identity, quantity, value and asset-detail links; unavailable vs empty distinction; market rows, footer and reference-price disclosure; stale/unavailable market states; token-only, content-aware CSS contract.

## Browser evidence

Real Orca browser against the isolated fixture server (`scripts/check-auth-http.mjs --serve-browser`, port 3199) using synthetic offline-auth and Devnet fixtures. No real credentials, sessions or services were used. The positive/partial/unavailable states come from a fixture extension (`DEBRO_OFFLINE_PORTFOLIO_MODE`) that is loaded only into isolated test processes and never imported by application code.

Screenshots under [screenshots/](screenshots/):

- Populated: `home-populated-1920/1440/1280/1024/768/390/320.png` and `home-populated-sidebar-expanded/collapsed-1440.png`.
- Empty (default): `home-1920/1440/1280/1024/768/390/320.png` and `home-sidebar-expanded/collapsed-1440.png`.
- Partial valuation: `home-partial-*`.
- Unavailable portfolio: `home-unavailable-*`.
- Catalog unavailable: `home-catalog-error-*`.

Machine-readable: [home-checks.json](home-checks.json) — 60 checks (12 per mode) asserting one visible Home per width, the heading, two-column vs stacked contract, top alignment and start-aligned (non-stretched) panels, document overflow, mobile bottom-nav clearance, panel radius/background, invested value and size/weight, allocation presence/absence, empty vs unavailable distinction, row counts/links and the Discover footer.

Reproduce:

```sh
npm ci
NEXT_PUBLIC_PRIVY_APP_ID=coffline00000000000000000 PRIVY_APP_SECRET=synthetic-not-a-secret npm run build
DEBRO_OFFLINE_PORTFOLIO_MODE=populated node scripts/check-auth-http.mjs --skip-build --serve-browser
# in another shell, set the synthetic cookie and run the capture for the mode:
node scripts/capture-home-evidence.mjs <orcaPageId> populated
```

Repeat with `DEBRO_OFFLINE_PORTFOLIO_MODE=partial|rpc-error`, the default (empty), or `DEBRO_OFFLINE_CATALOG_MODE=error`.

## Limitations

- Screenshots use a synthetic offline-auth session and Google Chrome through Orca. Physical iOS/Android and cross-browser (Safari/Firefox) verification were not captured.
- Mobile device-metric emulation reports `innerWidth` 322 at a 320 request (a 2px rounding); the actual value is recorded per width.
- Positive, partial and unavailable portfolio states were produced only with the isolated Devnet fixture, never with production data; the live development deployment returns an empty portfolio.
- The existing approved temporary development dependency exception is unchanged and its high findings are not claimed as resolved.
- This branch is an unmerged Draft PR: no auto-merge, no ready-for-review transition, no merge.
