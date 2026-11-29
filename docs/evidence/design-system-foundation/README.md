# Design System Foundation — evidence

- Base: `311191a1` (`origin/development`)
- Branch: `feat/design-system-foundation`
- Specimen: development-only `/design-system`; a production build or `next start` returns 404
- Reviewed head: recorded in the Draft PR (this branch is not merged)

## What was implemented

- Semantic `--ds-*` tokens in `app/globals.css`: color, hover/active/focus/disabled/loading/status/selected states, geometry, spacing and typography. Light is the only active application theme; the dark foundation is scoped to `.ds-specimen[data-theme="dark"]`.
- Shared components in `components/ui/`: Surface, Button, IconButton, Input, SegmentedControl, BuySellSelector, CompactControl, FinancialText, Skeleton and StateMessage, plus a typed barrel export.
- Isolated interactive specimen at `/design-system` with light/dark selection, all component variants and states, and an illustrative investment ticket.
- Selective existing-app integration only: the shared focus indicator color and the broker/auth skeleton token values. No page structure, financial data, authentication, wallet or routing behavior was changed.

## Automated validation

| Gate | Command | Result |
| --- | --- | --- |
| Reproducible install | `npm ci --include=dev` from the committed lockfile | Pass |
| Lint | `npm run lint` | Pass |
| Strict TypeScript / Next route types | `npm run typecheck` | Pass |
| Unit tests | `npm test` | Pass — 133 tests (25 new) |
| Production build | `npm run build` with synthetic non-secret CI env | Pass |
| Offline auth HTTP | `node scripts/check-auth-http.mjs --skip-build` | Pass — 93 checks |
| Dependency audit | `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs` | 12 high findings, all under the Owner-approved temporary development exception (expires 2026-12-24). Not vulnerability-free. |
| Whitespace | `git diff --check` | Pass |

## Contrast

All 52 audited foreground/surface pairs pass WCAG AA. Full machine-readable results: [contrast.json](contrast.json).

| Token | Approved value | Measured | Replacement | Measured |
| --- | --- | --- | --- | --- |
| Light secondary text | `#777982` | 3.51–4.16:1 | `#65676F` | 4.56–5.40:1 |
| Light Sell foreground | `#A34B55` | 4.44:1 on `#F2DFE1` | `#9E454F` | 4.80:1 |
| Dark focus | not defined | — | `#8AB4F8` | 7.54:1 on `#202228` |

Positive `#32674D`, negative/error `#A33F49`, warning `#7A5A16`, selected, disabled (exempt) and all dark-theme pairs were also verified.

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
| Illustrative ticket | [investment-ticket-390.png](investment-ticket-390.png) |
| Dark illustrative ticket | [dark-investment-ticket-390.png](dark-investment-ticket-390.png) |
| Button variants, disabled and loading | [buttons-states-1440.png](buttons-states-1440.png) |
| Keyboard focus (`:focus-visible`) | [focus-primary-1440.png](focus-primary-1440.png) |
| Loading/empty/error/unavailable/stale | [states-1440.png](states-1440.png) |

Machine-readable checks: [browser-checks.json](browser-checks.json) — 14 checks, 0 failures. They verify no document-level overflow at 1440/390/320, exactly one specimen root, theme not applied to the document root, accessible names for icon buttons and radiogroups, labels for every input, a labelled ticket amount, a non-submitting Review button, tabular numerals, the Buy/Sell selected mapping, a keyboard-visible focus indicator, and disabled skeleton/spinner animation under reduced motion.

## Production boundary

[production-boundary.txt](production-boundary.txt) records the production server result: `GET /design-system` returns `404` with the global not-found page, while `/login` and `/` remain `200`.

## Existing application regression

[regression-checks.json](regression-checks.json) — 28 checks, 0 failures across `/design-preview` (Home), `/design-preview/discover`, `/design-preview/portfolio`, `/design-preview/assets/apple`, a 404 route and `/login` at 1440, 1024, 768, 390 and 320px. Each route renders its expected marker and heading, keeps its URL, and has no document-level horizontal overflow.

Before/after captures of the same authenticated routes at the base commit and this branch are under [before/](before/) and [regression/](regression/). Default-state screenshots are visually equivalent; the only intended existing-app deltas are the shared focus-indicator color and skeleton tint/radius.

The synthetic production harness cannot initialize a real Privy app in the browser, so the login layout was captured from the unconfigured local dev server (`NEXT_PUBLIC_PRIVY_APP_ID` unset, which renders the existing AuthCard with the unavailable message). No production credentials were used.

## Local reproduction

```sh
git fetch origin
git switch feat/design-system-foundation
npm ci
npm run dev
```

Open `http://localhost:3000/design-system`. Use the Light/Dark selector, `?theme=dark`, `?trade=sell`, `?pct=50`, `?focus=ds-focus-primary`, or anchors such as `#ticket` and `#states`.

## Limitations and deviations

- Dark mode is specimen-only. There is no global theme switch, persistence or OS activation in this milestone.
- The specimen is development-only and returns 404 in production; it has no navigation entry or deployment.
- Existing pages were not restructured. Generic buttons and inputs were not mechanically replaced, to avoid changing page composition or behavior; integration is limited to the shared focus color and skeleton tokens.
- The TradingView widget may render empty in an offline harness; this is existing behavior and unrelated to this milestone.
- The 12 high dependency findings remain under the approved temporary development exception and are not claimed as resolved.
- This branch remains an unmerged Draft PR. It has no auto-merge, no ready-for-review transition and no merge.
