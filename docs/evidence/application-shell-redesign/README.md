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

- Header height 56px; search 100% with a 320px cap; brand ≥120px wide preserving aspect ratio.
- Sidebar expanded 224px / collapsed 64px; navigation items 40px tall, 12px inline padding, 4px gaps, 8px radius, 20px icons, 14px labels at weight 500 (600 active).
- Active item: primary surface, dark text, weight 600 and a 3px brand leading indicator.
- Inactive items: muted text, transparent background; hover uses the soft secondary surface.
- Collapse state is kept across client-side navigation in memory only; nothing is written to storage, cookies or an account.

## Responsive behavior (verified)

| Breakpoint | Sidebar | Notes |
| --- | --- | --- |
| ≥1280px | Expanded by default, manually collapsible | Centered search, 24px content gutter. |
| 901–1279px | Compact (64px) by default, manually expandable | 16px content gutter. |
| ≤900px | None (mobile shell) | 56px header, icon brand, search icon + account on the right, 64px bottom navigation. |

Document-level horizontal overflow was checked at every width and none was found, including 320px.

## Automated validation

| Gate | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | Pass |
| Typecheck | `npm run typecheck` | Pass |
| Unit tests | `npm test` | Pass — 151 (13 new shell tests) |
| Production build | `npm run build` | Pass |
| Offline auth HTTP | `node scripts/check-auth-http.mjs` | Pass — 93 checks |
| Dependency audit | `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs` | 12 approved highs under the unchanged exception; 0 critical |
| Docs + whitespace | foundation validation script, `git diff --check` | Pass |

## New focused tests

`tests/application-shell.test.mts` — one navigation source, exact-path active matching (asset detail selects nothing), breakpoint thresholds, per-breakpoint defaults, manual override attribute, localized entries.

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

- [Sidebar expanded 1440](screenshots/sidebar-expanded-1440.png)
- [Sidebar collapsed 1440](screenshots/sidebar-collapsed-1440.png)
- [Search dialog 1440](screenshots/search-dialog-1440.png)
- [Account menu 1440](screenshots/account-menu-1440.png)
- [Mobile Portfolio 390](screenshots/mobile-portfolio-390.png)

Machine-readable checks: [shell-checks.json](shell-checks.json) — 43 checks, 0 failures. They assert one visible shell root, one sidebar and one mobile navigation, the 56px header, single visible active navigation item, no document overflow, the official brand mark present once, the skip link, mobile navigation pinned to the viewport bottom with equal-width items, and content clearing the bottom navigation when scrolled to the end. Sidebar checks cover the 224/64px widths, label visibility and preservation, `aria-expanded`, and the active indicator.

Reproduce with `node scripts/capture-shell-evidence.mjs <orcaBrowserPageId>` against the synthetic server on `127.0.0.1:3199`.

## Limitations

- Screenshots use a synthetic offline-auth session and Google Chrome through Orca. Physical iOS/Android and cross-browser (Safari/Firefox) verification were not captured.
- `:focus-visible` cannot be triggered in the automated tab because the browser window is not OS-focused; focusability, tab order and the shipped focus rule are asserted instead, and keyboard focus was confirmed by tabbing to each control.
- The existing authenticated shell shows a Next.js offscreen copy of the route tree inside `[hidden]`; assertions are scoped to the single visible renderer.
- The 12 high dependency findings remain under the approved temporary development exception and are not claimed as resolved.
- This branch is an unmerged Draft PR: no auto-merge, no ready-for-review transition, no merge.
