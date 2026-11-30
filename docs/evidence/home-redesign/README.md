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
| `home/home-layout.tsx` | Compact `Home` heading and the content-aware two-column grid. |
| `home/invested-assets-panel.tsx` | Invested assets label, USD value, checked timestamp and optional allocation. |
| `home/allocation-bar.tsx` | Thin 8px segmented allocation bar with a labelled legend (never colour-only). |
| `home/positions-panel.tsx` | `Your positions` header + `View portfolio`, up to five real rows, empty/unavailable states. |
| `home/market-panel.tsx` | `Explore the market`, up to four verified assets, a collapsed `Indicative USD prices` disclosure, footer and broken/stale states. |
| `home/asset-row.tsx` | Compact navigable row shared by positions and market. |
| `home/home-view.mts` | Pure state mapping, allocation gating and deterministic market selection. |
| `app/design-preview/sorting.mts` | Existing deterministic row sorting extracted from `table-data.mts` so Home can reuse it without importing demo fixtures. |

`app/design-preview/holdings-summary.tsx` (the previous single-column Home summary) was removed; the page now renders `HomeOverview`.

## Design system usage

- Consumes semantic `--ds-*` tokens only. New styles live in `app/design-preview/home.css`, which contains no raw colors (asserted by a render test).
- Two dedicated categorical tokens in `app/globals.css` drive the allocation bar: `--ds-color-category-stock` (`#64739A`) and `--ds-color-category-etf` (`#B8C5D6`), identical in the light and dark foundations. Neither is green or red (reserved for financial performance and semantic states). Against the light panel surface `#FAFAFA`, stock measures 4.51:1 and ETF 1.68:1; the two fills differ by 2.69:1. ETF is therefore always paired with a labelled legend (category names and percentages) and the 2px surface-coloured separator, so the information never depends on colour.
- Panels use the shared `Surface` (primary, 12px radius), the legacy panel padding is reduced to 16px inside the Home sheet, and financial values use tabular numerals via the shared `FinancialText` (headline 40px desktop / 32px mobile, weight 500). Buttons use the approved pill `Button`.
- Light remains the only active theme; the dark-theme token architecture is preserved without enabling dark mode.

## Layout contract (verified)

- Content-aware: the two-column grid is driven by a CSS container query on the Home content width (`@container home (min-width: 880px)`), so expanding or collapsing the sidebar reflows the page without a viewport breakpoint or a remount.
- Two columns ≈65 / 35 with a 12px gap, both top-aligned (`align-items: start`), natural content-driven heights.
- One column below the container threshold, in DOM order: heading → Invested assets → Your positions → Explore the market.
- Results per width (populated state):

| Width | Columns | Main / aside | Notes |
| --- | --- | --- | --- |
| 1920 | 2 | 1063 / 573 px | Full shell, 24px gutter |
| 1440 | 2 | 751 / 405 px | Expanded rail |
| 1280 | 2 | 647 / 349 px | Expanded rail |
| 1024 | 2 | 595 / 321 px | Compact rail (64px) |
| 768 | 1 | — | Stacked, 16px gutter |
| 390 | 1 | — | Stacked, 16px gutter |
| 320 | 1 | — | Stacked, values readable, no clipping |

Document-level horizontal overflow was checked at every width and none was found. Each `.home-row__amounts` is additionally asserted to stay inside its panel at every width (`rowContained`) and no value is allowed to ellipsize (`valueOverflow`), so a value cannot silently spill past a card edge. On mobile the last panel clears the fixed 64px bottom navigation when scrolled to the end (measured `marketBottom` < `navTop`: 820 < 836 at 768; 764 < 780 at 390 and 320).

## Financial correctness (verified)

| State | Invested assets | Your positions | Evidence |
| --- | --- | --- | --- |
| Confirmed empty holdings | `$0.00` + checked timestamp, no allocation | Approved empty copy + `Explore assets` → Discover | `home-*-320..1920` |
| No associated wallet | `Invested value unavailable` (holdings unreadable, never a false `$0.00`) | `No Solana wallet associated` | Unit/render tests (`home-redesign*`) |
| Complete positive holdings | Total + stocks/ETFs allocation bar and legend at every width | Up to 5 rows, quantity + USD value, asset links | `home-populated-*` |
| Partial valuation (one unpriced holding) | `Invested value unavailable`, allocation omitted, `Some holdings could not be valued.` | All rows shown, unpriced row renders an em dash (announced as `Value unavailable`) | `home-partial-*` |
| Unavailable portfolio (RPC failure) | `Invested value unavailable` + distinct load-failure note | `Your positions are unavailable` + retry guidance; never the empty state | `home-unavailable-*` |
| Catalog unavailable | Unavailable (holdings need verified mints) | Unavailable | Market panel shows `Market data unavailable` + Refresh; Discover link retained | `home-catalog-error-*` |
| Stale snapshot | Total withheld as unavailable | Real rows retained | Unit tests (`home-redesign.test.mts`) |

In the default (empty) fixture only one asset (AAPLx) is mint-verified, so the market panel legitimately shows a single row there; the populated/partial/unavailable fixtures add three verified stock/ETF assets so the four-row layout is exercised.

`Invested assets` is the value of supported holdings, not total equity or cash. A numeric total appears only when every position has a compatible indicative USD value; otherwise the panel shows an unavailable state rather than a partial subtotal. Scaled UI positions are valued as unavailable by the existing rules. These behaviours were not changed.

## Corrected during the milestone

The first capture pass exposed two review blockers, both fixed and re-captured:

| Area | Defect found | Correction |
| --- | --- | --- |
| 1024px overflow | Market rows exceeded their column because list items defaulted to `min-width: auto`. | `.home-list` uses `grid-template-columns: minmax(0, 1fr)` and `li { min-width: 0 }`. |
| Row value escaping the panel | `.home-row__amounts` could shrink below its content (`flex: 0 1 auto`, `min-width: 0`) and push a `nowrap` value past the card edge at 1024/1280/320. | `.home-row__amounts` is now `flex: 0 0 auto` with `max-width`/`overflow` guard; `.home-row__value` ellipsizes inside itself. The capture asserts `rowContained` and `valueOverflow` at every width. |
| Evidence/pixels disagreement | The capture measured *before* the screenshot and used a fixed wait that raced the 15 s reference-price refetch; the mobile clearance measurement was `JSON.stringify`'d as a Promise so it recorded `{}`. Different widths flipped to partial between measure and shot. | Capture freezes the page clock after settling, waits until no position is marked unavailable and no stale banner is present, screenshots first, then re-measures the same frozen state; a width that cannot settle reloads and retries. Clearance is measured synchronously. All 60 checks now agree with the pixels (`node scripts/validate-home-evidence.mjs` reports 0 problems) and every clearance entry carries numeric values. |
| Unavailable vs partial copy | Both states showed the same headline. | The unavailable state adds a distinct note ("Your portfolio could not be loaded…"). |
| Heading outline | "Invested assets" was a paragraph. | It is now an `h2` (styled as the muted label) so the first panel appears in heading navigation. |
| Hover affordance | Row hover used a 1.13:1 tint. | Hover uses `--ds-color-active`. |

## Automated validation

| Gate | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | Pass |
| Typecheck | `npm run typecheck` | Pass |
| Unit + render tests | `npm test` | Pass — 172 (see `tests/home-redesign*.test.*`) |
| Production build | `npm run build` | Pass |
| Offline auth HTTP | `node scripts/check-auth-http.mjs` | Pass — 93 checks (Home private markers not leaked on denied requests) |
| Browser Home checks | `node scripts/capture-home-evidence.mjs <page> [mode]` | Pass — 60 checks across five modes, 0 failures |
| Dependency audit | `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs` | Unchanged approved temporary exception |
| Docs + whitespace | foundation validation, `git diff --check` | Pass |

### New focused tests

- `tests/home-redesign.test.mts` — invested/positions/market state mapping; confirmed-empty `$0.00`; complete positive total and allocation; partial/unavailable/stale handling; allocation omitted for unknown classifications, partial values and zero totals; positions limited to five, sorted by value; deterministic verified-only market selection; server-authorization and no-demo-fixture/no-provider-SDK source scope.
- `tests/home-redesign-render.test.mjs` — compact heading and single-column DOM order; `$0.00` only for confirmed absence; labelled allocation; partial total withheld; exact empty copy/CTA and Portfolio/Discover links; row identity, quantity, value and asset-detail links; unavailable values as an em dash with an accessible description (positions vs market); unavailable vs empty distinction; market rows, footer and the collapsed `Indicative USD prices` disclosure; stale/unavailable market states; token-only, content-aware CSS contract.

## Final refinements (Human Owner acceptance pass)

- Removed the `Your investment overview` and `Stocks and ETFs` subtitles; Home keeps a single compact heading per panel.
- Replaced the long market-price paragraph with a collapsed native `<details>` disclosure labelled `Indicative USD prices` (native disclosure marker visible), expanding to `Reference prices only, not executable quotes. Source timestamps are not provided.` (no charts reference). Native keyboard focus works; collapsed by default.
- Allocation categorical tokens updated to `#64739A` (stocks) / `#B8C5D6` (ETFs) in both themes; bar geometry, 8px height, separator and labelled legend preserved.
- Unavailable values render a muted, right-aligned em dash (`—`) with an accessible description (`Value unavailable` for positions, `Price unavailable` for market prices); never zero.
- Concise panel copy: `Some holdings could not be valued.` / `Your portfolio could not be loaded.` / `Your positions are unavailable.` + `Open Portfolio to retry.` / `Market data unavailable.` + `Asset data could not be loaded.`
- The capture now reads unavailability from the semantic `data-state="unavailable"` marker (not visible text) and asserts every unavailable value is an em dash with a description and every priced value is currency.

## Browser evidence

Real Orca browser against the isolated fixture server (`scripts/check-auth-http.mjs --serve-browser`, port 3199) using synthetic offline-auth and Devnet fixtures. No real credentials, sessions or services were used. The positive/partial/unavailable states come from a fixture extension (`DEBRO_OFFLINE_PORTFOLIO_MODE`) that is loaded only into isolated test processes and never imported by application code.

Screenshots under [screenshots/](screenshots/):

- Populated: `home-populated-1920/1440/1280/1024/768/390/320.png` and `home-populated-sidebar-expanded/collapsed-1440.png`.
- Empty (default): `home-1920/1440/1280/1024/768/390/320.png` and `home-sidebar-expanded/collapsed-1440.png`.
- Partial valuation: `home-partial-*`.
- Unavailable portfolio: `home-unavailable-*`.
- Catalog unavailable: `home-catalog-error-*`.

Machine-readable: [home-checks.json](home-checks.json) — 60 checks (12 per mode) asserting one visible Home per width, the heading, two-column vs stacked contract, top alignment and start-aligned (non-stretched) panels, document overflow, per-row value containment (`rowContained`) and no clipping (`valueOverflow`), mobile bottom-nav clearance (`marketBottom`/`navTop`), panel radius/background, invested value and size/weight, allocation presence/absence, empty vs unavailable vs no-wallet distinction, row counts/links and the Discover footer. Each mode's ready-state is asserted (for example populated must show a `$` total and an allocation at every width), so the JSON cannot record a different state from the pixels.

Reproduce:

```sh
npm ci
NEXT_PUBLIC_PRIVY_APP_ID=coffline00000000000000000 PRIVY_APP_SECRET=synthetic-not-a-secret npm run build
# starts the isolated server per mode, sets the synthetic cookie and captures:
sh scripts/capture-all-home-evidence.sh <orcaPageId>
```

Per mode it restarts the isolated server with `DEBRO_OFFLINE_PORTFOLIO_MODE=populated|partial|rpc-error`, the default (empty), or `DEBRO_OFFLINE_CATALOG_MODE=error`, then runs `node scripts/capture-home-evidence.mjs <orcaPageId> <mode>` and assembles the per-mode `checks-<mode>.json` into the committed `home-checks.json` (`node scripts/merge-home-evidence.mjs`). Validate the artifact with `node scripts/validate-home-evidence.mjs`.

Determinism: the capture freezes the page clock once the fixture settles (so 15 s reference-price refetch and 30 s quote expiry cannot flip the panel between measurement and screenshot), waits until no position is marked unavailable and no stale banner is present for a fully-valued fixture, takes the screenshot, then re-measures the same frozen state for the JSON. If a width cannot reach its expected state it reloads and retries, so a committed screenshot and its JSON record always describe one state.

## Limitations

- Screenshots use a synthetic offline-auth session and Google Chrome through Orca. Physical iOS/Android and cross-browser (Safari/Firefox) verification were not captured.
- Positive, partial and unavailable portfolio states were produced only with the isolated Devnet fixture, never with production data; the live development deployment returns an empty portfolio.
- The populated fixture holds three priced positions (AAPLx, MSFTx, QQQx). The market panel thresholds to four verified assets, so its fourth (VTIx in this fixture) is intentionally unpriced and renders an em dash announced as `Price unavailable`; this is a market reference row, not a portfolio position, and is identical at every width.
- The existing approved temporary development dependency exception is unchanged and its high findings are not claimed as resolved.
- This branch is an unmerged Draft PR: no auto-merge, no ready-for-review transition, no merge.
