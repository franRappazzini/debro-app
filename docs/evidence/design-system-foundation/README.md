# Design System Foundation — evidence

- Base: `311191a1` (`origin/development`)
- Branch: `feat/design-system-foundation`
- Specimen: development-only `/design-system`; a production build or `next start` returns 404
- Reviewed head: recorded in the Draft PR (this branch is not merged)

## What was implemented

- Semantic `--ds-*` tokens in `app/globals.css`: color, hover/active/focus/disabled/loading/status/selected states, geometry, spacing and typography. Light is the only active application theme; the dark foundation is scoped to `.ds-specimen[data-theme="dark"]`.
- Shared components in `components/ui/`: Surface, Button, IconButton, Input, SegmentedControl, BuySellSelector, CompactControl, FinancialText, Skeleton and StateMessage, plus a typed barrel export.
- Isolated interactive specimen at `/design-system` with light/dark selection, all component variants and states, and an illustrative investment ticket.
- Final visual polish: selected underlines removed at the Human Owner's direction, leaving soft fills plus weight 600 only; neutral pill backgrounds for full-width `CompactControlGroup`; a soft filled `Input` with a minimal bottom boundary; specimen-scoped root `color-scheme` for native scrollbars; and unit/side-aware ticket denomination and review text.
- Selective existing-app integration only: the shared focus indicator color and the broker/auth skeleton token values. No page structure, financial data, authentication, wallet or routing behavior was changed.

## Automated validation

| Gate | Command | Result |
| --- | --- | --- |
| Reproducible install | `npm ci --include=dev` from the committed lockfile | Pass |
| Lint | `npm run lint` | Pass |
| Strict TypeScript / Next route types | `npm run typecheck` | Pass |
| Unit tests | `npm test` | Pass — 138 tests (31 new) |
| Production build | `npm run build` with synthetic non-secret CI env | Pass |
| Offline auth HTTP | `node scripts/check-auth-http.mjs --skip-build` | Pass — 93 checks |
| Dependency audit | `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs` | 12 high findings, all under the Owner-approved temporary development exception (expires 2026-12-24). Not vulnerability-free. |
| Whitespace | `git diff --check` | Pass |

## Contrast

All 70 audited pairs pass WCAG AA: 48 text pairs and 22 non-text pairs. Full machine-readable results: [contrast.json](contrast.json); the file also records six surface-only selected deltas, all below 3:1. Selected underlines were removed by final Owner direction, leaving a documented selected-state contrast limitation.

| Token | Approved value | Measured | Replacement | Measured |
| --- | --- | --- | --- | --- |
| Light secondary text | `#777982` | 3.51–4.16:1 | `#65676F` | 4.56–5.40:1 |
| Light Sell foreground | `#A34B55` | 4.44:1 on `#F2DFE1` | `#9E454F` | 4.80:1 |
| Light control boundary | `#C4C6CD` | 1.32–1.63:1 | `#767981` | 3.36–4.17:1 |
| Light selected state | not defined | selected surface delta 1.14–1.18:1 | soft fill + weight 600 (underline removed) | below 3:1; limitation |
| Light full-width chips | transparent unselected | selected/unselected surface delta 1.17:1 | `#F0F0F2` / `#DDDFE4` with `#65676F` / `#202124` text | 4.96–12.07:1 text; fill/weight only |
| Dark control boundary | `#4A4E57` | 1.15–2.15:1 | `#9A9DA6` | 3.53–6.61:1 |
| Dark selected state | not defined | selected surface delta 1.24–1.65:1 | soft fill + weight 600 (underline removed) | below 3:1; limitation |
| Dark full-width chips | transparent unselected | selected/unselected surface delta 1.26:1 | `#292B32` / `#383B42` with `#A4A7B0` / `#F5F5F6` text | 5.88–10.29:1 text; fill/weight only |
| Dark focus | not defined | — | `#8AB4F8` | 7.54:1 on `#202228` |
| Filled input error boundary | surrounding error border | fill alone 1.09:1 light / 1.40:1 dark against page | 1px error-colored bottom border | 5.05:1 light / 7.03:1 dark |

Positive `#32674D`, negative/error `#A33F49`, warning `#7A5A16`, disabled (exempt) and all dark-theme text/boundary pairs were also verified. Selected segments and chips use the approved soft fill plus font-weight 600 only; no icon, underline, outline or reserved indicator space remains. The selected fill alone is below 3:1 against adjacent surfaces, which is recorded as a limitation rather than a passing non-text cue. The filled input uses the secondary surface with a minimal 1px bottom boundary because its fill alone is only about 1.09:1 against the page; the invalid state keeps an error-colored bottom boundary.

## Specimen browser evidence

Captured from a real headless Chrome session against `npm run dev` with CDP, at CSS-pixel viewports.

| Evidence | File |
| --- | --- |
| Light desktop 1440 | [light-desktop-1440.png](light-desktop-1440.png) |
| Light mobile 390 | [light-mobile-390.png](light-mobile-390.png) |
| Light mobile 320 | [light-mobile-320.png](light-mobile-320.png) |
| Dark desktop 1440 | [dark-desktop-1440.png](dark-desktop-1440.png) |
| Dark mobile 390 | [dark-mobile-390.png](dark-mobile-390.png) |
| Buy selected | [buy-selected-390.png](buy-selected-390.png) |
| Sell selected | [sell-selected-390.png](sell-selected-390.png) |
| Dark Sell selected | [dark-sell-selected-390.png](dark-sell-selected-390.png) |
| Generic segmented control | [segmented-1440.png](segmented-1440.png) |
| Outlined and filled inputs | [inputs-1440.png](inputs-1440.png) |
| Compact and full-width percentage controls | [compact-1440.png](compact-1440.png), [compact-390.png](compact-390.png) |
| Illustrative ticket — USD selected | [investment-ticket-390.png](investment-ticket-390.png) |
| Illustrative ticket — Units selected | [investment-ticket-units-390.png](investment-ticket-units-390.png) |
| Illustrative ticket at 320 | [investment-ticket-320.png](investment-ticket-320.png) |
| Selected chip hover (selection preserved) | [ticket-selected-chip-hover-390.png](ticket-selected-chip-hover-390.png) |
| Dark illustrative ticket — Units selected | [dark-investment-ticket-390.png](dark-investment-ticket-390.png) |
| Button variants, disabled and loading | [buttons-states-1440.png](buttons-states-1440.png) |
| Keyboard focus (`:focus-visible`) | [focus-primary-1440.png](focus-primary-1440.png) |
| Loading/empty/error/unavailable/stale | [states-1440.png](states-1440.png) |

Machine-readable checks: [browser-checks.json](browser-checks.json) — 21 checks, 0 failures. They verify no document-level overflow at 1440/390/320, exactly one specimen root, no `data-theme` on the document root, root `color-scheme` following the specimen theme, accessible names for icon buttons and radiogroups, labels for every input and the ticket amount, a non-submitting Review button, tabular numerals, the Buy/Sell selected mapping, zero selected underlines, zero selection icons/indicator markup and no decorative shadow, centered labels with 600/500 selected/unselected weights, two filled inputs with the secondary surface and a 1px bottom boundary only, equal-width full-width controls with an 8px gap, neutral pill backgrounds and no internal overflow, keyboard-visible focus, a selected chip that keeps its selected surface and weight on hover, dynamic USD/NSTx denomination and Review buy/Review sell copy, and disabled skeleton/spinner animation under reduced motion.

## Production boundary

[production-boundary.txt](production-boundary.txt) records the production server result: `GET /design-system` returns `404` with the global not-found page, while `/login` and `/` remain `200`.

## Existing application regression

[regression-checks.json](regression-checks.json) — 28 checks, 0 failures across `/design-preview` (Home), `/design-preview/discover`, `/design-preview/portfolio`, `/design-preview/assets/apple`, a 404 route and `/login` at 1440, 1024, 768, 390 and 320px. Each route renders its expected marker and heading, keeps its URL, and has no document-level horizontal overflow.

Before/after captures of Home, Discover, Portfolio, Asset Detail and 404 at 1440/390/320 are under [before/](before/) and [regression/](regression/). The 404 captures are pixel-identical. The others differ only by the live "Checked" timestamp text and third-party TradingView widget rendering; no design-system pixels changed. The 1024 and 768 widths were checked programmatically (marker, heading, URL and no horizontal overflow) but were not screenshotted. Login has no base capture: the login layout is untouched by the diff (`auth.css` changes only the skeleton token values) and was inspected on the unconfigured local dev server.

The synthetic production harness cannot initialize a real Privy app in the browser, so the login layout was captured from the unconfigured local dev server (`NEXT_PUBLIC_PRIVY_APP_ID` unset, which renders the existing AuthCard with the unavailable message). No production credentials were used.

## Local reproduction

```sh
git fetch origin
git switch feat/design-system-foundation
npm ci
npm run dev
```

Open `http://localhost:3000/design-system`. Use the Light/Dark selector, `?theme=dark`, `?trade=sell`, `?pct=50`, `?unit=units`, `?focus=ds-focus-primary`, or anchors such as `#ticket`, `#inputs`, `#segmented`, `#compact` and `#states`.
The specimen sets the root `color-scheme` so native scrollbars follow the active specimen theme; the previous value is restored on unmount.

## Limitations and deviations

- Dark mode is specimen-only. There is no global theme switch, persistence or OS activation in this milestone.
- The specimen is development-only and returns 404 in production; it has no navigation entry or deployment. Its client chunk is still emitted in the production build, but it contains presentational code and illustrative copy only, with no secrets, data access or execution path.
- Existing pages were not restructured. Generic buttons and inputs were not mechanically replaced, to avoid changing page composition or behavior; integration is limited to the shared focus color and skeleton tokens. Skeleton and focus integration is covered by tests and the specimen focus capture; no separate existing-page loading/focus screenshots were taken.
- The selected-state underline was removed at the Human Owner's final direction. No icon or permanent outline was added. Soft selected fills alone measure 1.14–1.65:1 against adjacent surfaces, so the state cue now relies on fill plus weight 600; this is a known limitation rather than a claim of independently passing WCAG 1.4.11. Focus remains a separate visible outline.
- The filled input retains a minimal 1px bottom boundary because the secondary-surface fill alone is insufficient non-text contrast.
- Scrollbar theming uses native `color-scheme`. Chromium was verified through the computed root `color-scheme`; Safari/WebKit remote automation timed out and required enabling remote automation, so native Safari scrollbar rendering was not independently captured in this environment.
- The TradingView widget may render empty in an offline harness; this is existing behavior and unrelated to this milestone.
- The 12 high dependency findings remain under the approved temporary development exception and are not claimed as resolved.
- This branch remains an unmerged Draft PR. It has no auto-merge, no ready-for-review transition and no merge.
