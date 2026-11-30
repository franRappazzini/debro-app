# Discover redesign — evidence

Reference milestones: [Design System Foundation](../design-system-foundation/README.md) (PR #115), [Application Shell redesign](../application-shell-redesign/README.md) (PR #117) and [Home redesign](../home-redesign/README.md) (PR #119).

- Base: `development` @ `04fcbac8` (Home redesign merged)
- Branch: `feat/discover-redesign` (Draft PR, unmerged)
- Issue: #120
- Scope: the Discover composition, its reusable presentational table/pager/disclosure primitives and the shared icon additions. No new financial functionality, queries, providers, routes or dependencies.

## What changed

| Component | Responsibility |
| --- | --- |
| `app/design-preview/discover-explorer.tsx` | Binds the existing catalog and indicative-reference-price queries to the panel; owns URL-backed filtering, sorting and pagination updates. |
| `app/design-preview/discover-panel.tsx` | Presentational toolbar, financial table, mobile list, pagination, states and the single market-data disclosure. |
| `app/design-preview/discover-columns.tsx` | Discover column definitions (order, widths, alignment, sort labels), mobile meta/price helpers and sort options. |
| `app/design-preview/discover-view.mts` | Pure state distinction (failure vs empty catalog vs filtered empty) and page-range math. |
| `app/design-preview/discover-loading.tsx` | Skeleton rows matching the final table geometry. |
| `app/design-preview/discover.css` | Token-only Discover layout and the content-aware 680px panel contract. |
| `components/ui/FinancialTable.tsx` | Typed presentational table: rows, column definitions, widths, alignment, sort state and callbacks via props. |
| `components/ui/SortableColumnHeader.tsx` | Accessible sort button; the arrow is rendered only for the active column. |
| `components/ui/Pagination.tsx` | Compact result summary plus circular previous/next controls and page indicator. |
| `components/ui/Disclosure.tsx` | Native `<details>`/`<summary>` disclosure with the marker kept visible. |
| `app/design-preview/table-data.mts` | Discover state restricted to Asset/Type/Market; legacy `price`/`change` values normalize to Asset ascending. |
| `components/ui/Icon.tsx`, `ui.css`, `index.ts` | Added `refresh`, `chevron-left` and `chevron-right` icons and the shared table/pager/disclosure styles. |

The legacy `app/design-preview/financial-table.tsx` remains in place and untouched for Portfolio, so Portfolio keeps its existing appearance and behavior until its own redesign. `CatalogStatus` remains in use by Asset Detail and global search; Discover uses only its existing `useSnapshotStatus` hook.

## Design System usage

- Consumes semantic `--ds-*` tokens only. `discover.css` contains no raw colors (asserted by a render test). The application background, panel surface, radius and typography come from the existing tokens; light remains the only active theme and the dark foundation is untouched.
- Panel: shared `Surface` (primary, 12px radius, `md` padding = 16px), 12px section spacing.
- Toolbar: existing `CompactControlGroup`/`CompactControl` compact pills (32px, pill geometry, soft selected fill, transparent inactive), existing filled `Input` (260x40 desktop, 10px radius, search icon, accessible label hidden visually), and existing shared `IconButton` (40px circular, `Refresh market data`).
- Table: shared `FinancialTable`, 40px header, 56px minimum rows, 32px logos, 14px/500 tickers, 13px muted names, 14px muted Type/Market, 15px/500 tabular Price, subtle horizontal separators, no vertical borders or alternating rows, soft neutral hover and visible keyboard focus.
- The shared components import no xStocks, Portfolio, Privy, Solana or Jupiter code; Discover owns formatting, navigation and column copy.

## Discover table contract

| Column | Width | Alignment | Sorting |
| --- | --- | --- | --- |
| Asset | 46% | Left | Asset |
| Type | 16% | Left | Type |
| Market | 22% | Left | Market |
| Price | 16% | Right (tabular) | Disabled |

- Price sorting is intentionally disabled: indicative prices are fetched for the visible page, not the complete catalog. The Price header is a plain label, not a button.
- Only the active column shows an ascending/descending arrow; other sortable headers remain labelled buttons with visible focus.
- Legacy `sort=price` and `sort=change` URLs normalize to Asset ascending. Supported sort, query, category and page round-trip through the URL; filter/search/sort changes reset to page 1.
- Missing Type, Market or Price renders a muted em dash with an accessible description (`Type unavailable`, `Market unavailable`, `Price unavailable`). Missing values are never replaced with zero.

## Layout contract (verified)

The responsive switch is a container query on the panel width, not the viewport. At a panel width of 680px or more the four-column table is shown; below it the toolbar stacks into two rows and the mobile Asset/Price list plus six-option native sort selector are shown. Both projections derive from the same rows, sort state and column definitions; the hidden projection is removed from the accessibility tree by `display: none`.

| Viewport | Panel width | Search width | Projection | Result |
| --- | --- | --- | --- | --- |
| 1440 | 1153px (scrolling table) | 260px | Desktop table | 25 rows, `1–25 of 30 assets` |
| 1024 | 913px | 260px | Desktop table | 25 rows, `1–25 of 30 assets` |
| 390 | 358px | 278px | Mobile list | 25 rows, `1–25 of 30 assets` |
| 320 | 288px | 208px | Mobile list | 25 rows, `1–25 of 30 assets` |

Panel widths vary by a few pixels when a page has no vertical scrollbar; the container query still resolves to the expected projection. The mobile search field keeps an 8px gap from the 40px refresh control at every width (208px field in a 288px panel at 320), and the mobile `Type · Market` line is indented 40px so it aligns with the ticker/name rather than the logo. No horizontal overflow, clipped price or mobile bottom-navigation overlap was found at any captured width.

## States (verified)

| State | Rendering | Evidence |
| --- | --- | --- |
| Loading | Skeletons with the final row/toolbar geometry; no financial values | Unit/render tests (`DiscoverLoading`) |
| Rows | Four desktop columns or mobile Asset/Price rows, pagination, disclosure | `discover-1440/1024/390/320` |
| Category filter | `ETFs` selected; only the ETF row; `1–1 of 1 asset`; both pager controls disabled | `discover-filtered-1440` |
| Local search | `aapl` matches one asset with a resolved price | `discover-search-1440` |
| Sorting | Market descending; arrow on Market only; SPYx first | `discover-sorted-1440` |
| Pagination | Page 2 shows `26–30 of 30 assets`; previous enabled, next disabled | `discover-page2-1440` |
| Filtered empty | `No assets found`, guidance and secondary `Reset filters` pill; no result count | `discover-empty-1440` |
| Empty catalog | Compact `No assets available`; never confused with a filtered search | `discover-catalog-empty-1440` |
| Catalog unavailable | Neutral `Market data unavailable` + `Asset data could not be loaded.` + `Retry`; no zero count | `discover-unavailable-1440` |
| Stale catalog | Compact `Showing older market data.` warning while rows remain visible | `discover-stale-1440` |
| Missing values | Muted em dashes with accessible descriptions | `discover-missing-1440` |

The stale capture waits 66 seconds so the existing 60-second freshness window genuinely expires; reference prices keep refreshing during that time, so the warning is shown with real rows rather than hiding the table.

## Pagination and disclosure

- Pagination remains 25 assets and URL-backed. The footer shows the actual visible range (`1–25 of 30 assets`, `1–1 of 1 asset`, `26–30 of 30 assets`) on the left and circular previous/next icon buttons plus `page / pages` on the right. Disabled states are asserted for the first page, the only page and the last page.
- The former long catalog line and price paragraph are replaced by exactly one native collapsed disclosure labelled `Market data information`. Expanding it shows the catalog source and environment, the catalog checked timestamp explicitly labelled as a catalog check time (not a price timestamp), `Reference prices only, not executable quotes. Source timestamps are not provided.` and `Market identifies the underlying exchange.` Failures and staleness remain visible outside the disclosure.

## Corrected during review

The independent UI review inspected the first capture pass and found two blocking visual defects. Both were fixed and re-captured; the final machine-readable check asserts the corrected geometry.

| Area | Defect found | Correction |
| --- | --- | --- |
| 320px toolbar | The mobile search field did not shrink below its intrinsic width, so the 40px refresh control overlapped its right edge at the narrowest panel. | The search field is capped at `calc(100% - 48px)`, uses a zero flex basis and `minmax(0, 1fr)` grid track, and both the field and input are allowed to shrink. The final capture measures a 208px field, an 8px gap and no overlap at 320px. |
| Mobile identity | The `Type · Market` secondary line started under the 32px logo while the ticker/name were indented, leaving the line visually detached (and a stray-looking em dash for assets with no metadata). | The secondary line now always renders in `.discover-mobile-meta` with a 40px inline start (32px logo + 8px gap), aligning it with the ticker/name. The capture measures the text alignment and the 40px padding. |

A smaller cleanup also followed the code review: the Discover column order and geometry now come from one `discoverColumnSpecs` source consumed by the desktop column builder.

## Automated validation

| Gate | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | Pass |
| Typecheck | `npm run typecheck` | Pass |
| Unit + render tests | `npm test` | Pass — 187 tests (includes the new Discover suites) |
| Production build | `npm run build` | Pass |
| Offline auth HTTP | `node scripts/check-auth-http.mjs --skip-build` | Pass |
| Browser Discover checks | `sh scripts/capture-all-discover-evidence.sh <orcaPageId>` | Pass — 17 records across three fixture modes, 0 problems |
| Dependency audit | `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs` | Unchanged approved temporary exception |

### New focused tests

- `tests/discover-redesign.test.mts` — 25-row default and page clamping; legacy `price`/`change` normalization; supported Asset/Type/Market deterministic sorting with unknown values last; filter/search before pagination; URL round-trip; failure vs empty catalog vs filtered-empty distinction; pagination ranges.
- `tests/discover-redesign-render.test.mjs` — toolbar controls; four-column order and widths; Price non-interactivity; one sort arrow; identity, metadata, price alignment and asset links; missing-value em dashes with descriptions; distinct state copy; pagination disabled states; collapsed native disclosure copy; token-only container-aware CSS; domain-free shared components.

## Browser evidence

Real Orca browser against the isolated offline-fixture server (`scripts/serve-discover-fixture.mjs`, port 3199) with a synthetic Privy session and Devnet fixtures. No real credentials, sessions or services were used.

Screenshots under [screenshots/](screenshots/):

- Responsive: `discover-1440.png`, `discover-1024.png`, `discover-390.png`, `discover-320.png`.
- Filter, search, sorting, pagination: `discover-filtered-1440.png`, `discover-search-1440.png`, `discover-sorted-1440.png`, `discover-page2-1440.png`.
- States: `discover-empty-1440.png`, `discover-catalog-empty-1440.png`, `discover-unavailable-1440.png`, `discover-stale-1440.png`, `discover-missing-1440.png`.
- Disclosure: `discover-disclosure-1440.png`.

Machine-readable: [discover-checks.json](discover-checks.json) — 17 records (eleven default-mode captures, one expanded disclosure content check, one keyboard/accessibility record, one clearance record per mobile width, and the empty/unavailable modes). Each record asserts one visible panel, the `Discover` heading, panel radius/background/padding, 40px refresh, search label/placeholder, collapsed disclosure, overflow and mobile price clipping; desktop records assert four columns, three sortable headers, exactly one arrow, right-aligned prices and row/logo geometry; records also assert result counts, disabled states and state copy.

Reproduce:

```sh
npm ci
NEXT_PUBLIC_PRIVY_APP_ID=coffline00000000000000000 PRIVY_APP_SECRET=synthetic-not-a-secret npm run build
# create an Orca browser tab in this worktree, then:
sh scripts/capture-all-discover-evidence.sh <orcaPageId>
```

Per mode the script restarts the isolated server with the default fixture, `DEBRO_OFFLINE_CATALOG_MODE=empty` or `DEBRO_OFFLINE_CATALOG_MODE=error`, sets the synthetic cookie and captures. `node scripts/merge-discover-evidence.mjs` assembles `discover-checks.json` and re-validates the invariants.

## Limitations

- Screenshots use a synthetic offline-auth session and Google Chrome through Orca. Physical iOS/Android and cross-browser (Safari/Firefox) verification were not captured.
- The empty catalog and unavailable states were produced only with isolated offline fixture modes; they never enter application code paths. The stale state was produced by waiting out the real 60-second freshness window.
- The test fixture contains 30 assets: one priced AAPLx, one unpriced ETF (SPYx) and 28 metadata-only assets, which is useful for missing-value and pagination coverage but is not representative of live catalog size.
- Portfolio intentionally keeps the legacy table until its dedicated redesign.
- The existing approved temporary development dependency exception is unchanged and its high findings are not claimed as resolved.
- This branch is an unmerged Draft PR: no ready-for-review transition, no auto-merge and no merge.
