# Application Shell Redesign — evidence

Reference milestone: [Design System Foundation](../design-system-foundation/README.md) (PR #115).

- Base: `124dc04d421ab5112acf8ccacc842c12fa470ed5` (`origin/development`, includes PR #115)
- Branch: `feat/application-shell-redesign` (Draft PR, unmerged)
- Scope: shared application structure and navigation only. No page content redesign, no financial functionality, no authentication, wallet, provider or route changes.

## What changed

Shell structure moved into reusable components under `components/shell/`:

| Component | Responsibility |
| --- | --- |
| `ApplicationShell` | Grid: header + sidebar column + main content; owns only presentation state. |
| `AppHeader` | 56px header: brand (wordmark or compact icon), centered search, account control. |
| `AppSidebar` | Desktop/tablet vertical navigation; sticky below the header; collapse control at the bottom. |
| `NavigationItem` | One destination as a real `Link` with `aria-current`, or a disabled button when unavailable. |
| `MobileNavigation` | Bottom navigation for the mobile shell. |
| `navigation.mts` | The single typed navigation configuration and the breakpoint/active-route helpers both surfaces share. |

`broker-shell.tsx` now composes `ApplicationShell` and keeps only the existing demo/workspace notice. `broker-data.mts` re-exports the shared navigation config so existing page code and tests read one source.

## Design system usage

- Consumes semantic `--ds-*` tokens only; shell styles live in `components/shell/shell.css` with no raw colors.
- Palette, geometry, typography and shared component appearance are unchanged. No gradients, decorative shadows, dark navy sidebar, checkmarks or generic dashboard styling.
- Official SVGs (`public/brand/debro-logo.svg`, `debro-icon.svg`) are used unchanged as color masks; their byte hashes remain guarded by the existing unit test.
- Light remains the only active theme; the shell adds no theme switch and stays compatible with the existing dark-theme token architecture.

## Desktop shell contract (verified)

- Header height 56px; search reaches its approved **320px** width on wide desktops (280px floor when the header is tight), 36px tall, optically centred; brand 120px wide preserving aspect ratio.
- Sidebar expanded 224px / collapsed 64px; navigation items 40px tall, 12px inline padding, 4px gaps, 8px radius, 20px icons, 14px labels at weight 500 (600 active).
- Active item: primary surface, dark text, weight 600 and a 3px institutional-navy leading indicator.
- Inactive items: muted text, transparent background; hover uses the soft secondary surface.
- The collapse/expand control is pinned to the **bottom** of the available sidebar viewport (below the header) in both states, on tall and short viewports.
- Collapse state is kept across client-side navigation in memory only; nothing is written to storage, cookies or an account. An explicit choice applies only to the breakpoint it was made at and is discarded when the viewport crosses a breakpoint.

## Corrections in this revision

The first shell commit landed the structure but left four defects, corrected here and re-verified in the browser:

| Area | Defect | Correction |
| --- | --- | --- |
| Sidebar collapse control | Rendered directly below the nav items. | Sidebar now fills the space below the header (`height`, sticky) and the footer is pinned to the bottom; only the nav scrolls on short viewports. |
| Collapsed brand logo | Isotipo rendered at ~17px because the SVG's 1024 viewBox is mostly whitespace. | Enlarged the mask box to 48px (ink ≈29×18px) and centred it over the 64px rail; SVG paths/geometry untouched. |
| Mobile brand logo | Compact media query leaked below 900px, showing the isotipo instead of the wordmark. | Compact defaults scoped to `901–1279px`; mobile shows the official horizontal wordmark at 120px. |
| Global search width | Grid `auto` column collapsed the trigger to ~222px. | Definite `minmax(280px, 320px)` middle track; measured **320×36** and centred at ≥1280px. |
| Navigation colours | `.broker-shell a` (0,1,1) overrode muted labels, so inactive links/icons were navy. | Colour rules scoped under `.shell-sidebar` (0,2,x) so inactive=muted, active=primary text, active bg=primary surface, indicator=navy; unrelated page links untouched. |
| Stale override | Collapsing at 1440, crossing to 1024 and returning to 1440 stayed collapsed. | `retainedOverride` drops an override on a breakpoint change (adjust-state-during-render), so returning re-defaults open. |
| Duplicate skip link | Authenticated pages rendered **two** "Skip to main content" links — the layout wrapper and the shell each added one. | The shell owns the single skip link; the duplicate was removed from `verified-layout.tsx` and the capture now asserts exactly one per visible shell. |

## Responsive behavior (verified)

| Breakpoint | Sidebar | Notes |
| --- | --- | --- |
| ≥1280px | Expanded by default (224px), manually collapsible | Centred 320px search, 24px content gutter. |
| 901–1279px | Compact (64px) by default, manually expandable | 16px content gutter. |
| ≤900px | None (mobile shell) | 56px header, 120px horizontal wordmark, icon-only 36px search + account on the right, 64px bottom navigation. |

Document-level horizontal overflow was checked at every width and none was found, including 320px.

Colour contrast of the corrected navigation (computed from the shipped tokens): inactive label on app background **4.96:1**, inactive on the active surface **5.40:1**, active label **15.42:1**, navy indicator on surface **16.05:1**, focus ring **5.27:1** — all meet WCAG AA (4.5:1 text, 3:1 non-text).

## Automated validation

| Gate | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | Pass |
| Typecheck | `npm run typecheck` | Pass |
| Unit tests | `npm test` | Pass — 152 (14 new shell tests) |
| Production build | `npm run build` | Pass |
| Offline auth HTTP | `node scripts/check-auth-http.mjs` | Pass — 93 checks |
| Browser shell checks | `node scripts/capture-shell-evidence.mjs <page>` | Pass — 46 checks, 0 failures |
| Dependency audit | `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs` | 12 approved highs under the unchanged exception; 0 critical |
| Docs + whitespace | foundation validation script, `git diff --check` | Pass |

## New focused tests

`tests/application-shell.test.mts` — one navigation source, exact-path active matching (asset detail selects nothing), breakpoint thresholds, per-breakpoint defaults, manual override attribute, **override discarded on breakpoint crossing**, localized entries.

`tests/application-shell-render.test.mjs` — `NavigationItem` link/`aria-current`/indicator, disabled unavailable destinations as buttons, labels preserved for accessible names, mobile navigation equal items and single active state, sidebar destinations plus collapse control with `aria-expanded`, header brand marks and no extra actions.

## Browser evidence

Captured from a real Orca browser against the production build served with the committed offline auth/RPC fixtures (`scripts/check-auth-http.mjs`). The session is synthetic and non-secret; no real credentials, external services or access-control bypasses were used.

Screenshots under [screenshots/](screenshots/):

| Screen | 1920 | 1440 | 1024 | 768 | 390 | 320 |
| --- | --- | --- | --- | --- | --- | --- |
| Home | [1920](screenshots/home-1920.png) | [1440](screenshots/home-1440.png) | [1024](screenshots/home-1024.png) | [768](screenshots/home-768.png) | [390](screenshots/home-390.png) | [320](screenshots/home-320.png) |
| Discover | [1920](screenshots/discover-1920.png) | [1440](screenshots/discover-1440.png) | [1024](screenshots/discover-1024.png) | [768](screenshots/discover-768.png) | [390](screenshots/discover-390.png) | [320](screenshots/discover-320.png) |
| Portfolio | [1920](screenshots/portfolio-1920.png) | [1440](screenshots/portfolio-1440.png) | [1024](screenshots/portfolio-1024.png) | [768](screenshots/portfolio-768.png) | [390](screenshots/portfolio-390.png) | [320](screenshots/portfolio-320.png) |
| Asset Detail | [1920](screenshots/asset-detail-1920.png) | [1440](screenshots/asset-detail-1440.png) | [1024](screenshots/asset-detail-1024.png) | [768](screenshots/asset-detail-768.png) | [390](screenshots/asset-detail-390.png) | [320](screenshots/asset-detail-320.png) |

Additional states:

- [Sidebar expanded 1440](screenshots/sidebar-expanded-1440.png) — horizontal wordmark, collapse control at the bottom.
- [Sidebar collapsed 1440](screenshots/sidebar-collapsed-1440.png) — centred isotipo, collapse control at the bottom.
- [Default compact sidebar 1024](screenshots/home-1024.png) — 64px rail by default.
- [Short viewport 1440×420](screenshots/sidebar-short-viewport-1440x420.png) — sidebar fills the space below the header; control stays at the bottom.
- [Search dialog 1440](screenshots/search-dialog-1440.png) — 320px trigger, soft filled field.
- [Account menu 1440](screenshots/account-menu-1440.png)
- [Mobile header + navigation 390](screenshots/mobile-home-390.png) and [Mobile Portfolio 390](screenshots/mobile-portfolio-390.png)
- [Mobile header + navigation 320](screenshots/mobile-home-320.png)

Machine-readable checks: [shell-checks.json](shell-checks.json) — 46 checks, 0 failures. They assert one visible shell root, one sidebar and one mobile navigation, the 56px header, single visible active navigation item, no document overflow, exactly one official brand mark, the skip link, mobile navigation pinned to the viewport bottom with equal-width items, and content clearing the bottom navigation when scrolled to the end.

Per-width checks additionally verify the responsive contract on every route: 224px rail at ≥1280, 64px at 901–1279, no sidebar and a 120px horizontal logo with a 36px icon search at ≤900; the search measured 320×36 and centred on wide desktops; the collapse control pinned to the rail bottom minus its 12px padding; and the semantic colours (inactive `rgb(101,103,111)`, active `rgb(32,33,36)`, active surface `rgb(250,250,250)`, indicator `rgb(20,27,61)`).

Dedicated state checks cover: expanded/collapsed rail with label preservation, `aria-expanded`, isotipo centred over the rail (mark centre = icon centre = 32px), collapse kept across client-side navigation without a reload, the override reset when crossing breakpoints (`collapsedAt1440: 64 → compactDefault: 64 → expandedDefaultAfterReturn: 224`), the short-viewport rail (`railTop 56`, `railBottom 420`, control visible), the search dialog (focus trapped, Escape closes, focus restored, body scroll restored), the account menu, and the shipped focus-visible rule on a 40px, tabbable nav link.

Reproduce with `node scripts/capture-shell-evidence.mjs <orcaBrowserPageId>` against the synthetic server on `127.0.0.1:3199`.

## Limitations

- Screenshots use a synthetic offline-auth session and Google Chrome through Orca. Physical iOS/Android and cross-browser (Safari/Firefox) verification were not captured.
- `:focus-visible` cannot be triggered in the automated tab because the browser window is not OS-focused; focusability, tab order and the shipped focus rule are asserted instead.
- The Orca/CDP viewport emulation does not itself dispatch `resize`, and a background tab does not advance CSS transitions; the capture script dispatches a real `resize` and finishes running transitions before measuring so it reproduces genuine browser behaviour. This is a harness detail, not an app change.
- The existing authenticated shell shows a Next.js offscreen copy of the route tree inside `[hidden]`; assertions are scoped to the single visible renderer. The earlier `224@1024` record came from measuring that offscreen copy before the emulated viewport applied; the script now sets the viewport first and waits for `innerWidth` and the rail width to settle.
- The 12 high dependency findings remain under the approved temporary development exception and are not claimed as resolved.
- This branch is an unmerged Draft PR: no auto-merge, no ready-for-review transition, no merge.
