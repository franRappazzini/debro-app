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
| Unit tests | `npm test` | Pass — 134 tests (27 new) |
| Production build | `npm run build` with synthetic non-secret CI env | Pass |
| Offline auth HTTP | `node scripts/check-auth-http.mjs --skip-build` | Pass — 93 checks |
| Dependency audit | `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs` | 12 high findings, all under the Owner-approved temporary development exception (expires 2026-12-24). Not vulnerability-free. |
| Whitespace | `git diff --check` | Pass |

## Contrast

All 76 audited pairs pass WCAG AA: 52 text/focus pairs and 24 non-text control-boundary and selected-state pairs. Full machine-readable results: [contrast.json](contrast.json).

| Token | Approved value | Measured | Replacement | Measured |
| --- | --- | --- | --- | --- |
| Light secondary text | `#777982` | 3.51–4.16:1 | `#65676F` | 4.56–5.40:1 |
| Light Sell foreground | `#A34B55` | 4.44:1 on `#F2DFE1` | `#9E454F` | 4.80:1 |
| Light control boundary | `#C4C6CD` | 1.38–1.63:1 | `#767981` | 3.36–4.17:1 |
| Light selected indicator | not defined | 1.14–1.18:1 surface delta | `#5F6169` 1px inset ring | 4.77–5.43:1 |
| Dark control boundary | `#4A4E57` | 1.91–2.15:1 | `#9A9DA6` | 3.53–6.61:1 |
| Dark selected indicator | not defined | — | `#A4A7B0` 1px inset ring | 3.98–7.46:1 |
| Dark focus | not defined | — | `#8AB4F8` | 7.54:1 on `#202228` |

Positive `#32674D`, negative/error `#A33F49`, warning `#7A5A16`, selected, disabled (exempt) and all dark-theme pairs were also verified. The 1px inset selected-state ring is the only added geometry required by WCAG 1.4.11; the control track itself remains borderless and shadow-free, and panel borders remain subtle and decorative.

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
| Illustrative ticket at 320 (deliberate balance wrap) | [investment-ticket-320.png](investment-ticket-320.png) |
| Selected chip hover (selection preserved) | [ticket-selected-chip-hover-390.png](ticket-selected-chip-hover-390.png) |
| Dark illustrative ticket | [dark-investment-ticket-390.png](dark-investment-ticket-390.png) |
| Button variants, disabled and loading | [buttons-states-1440.png](buttons-states-1440.png) |
| Keyboard focus (`:focus-visible`) | [focus-primary-1440.png](focus-primary-1440.png) |
| Loading/empty/error/unavailable/stale | [states-1440.png](states-1440.png) |

Machine-readable checks: [browser-checks.json](browser-checks.json) — 16 checks, 0 failures. They verify no document-level overflow at 1440/390/320, exactly one specimen root, theme not applied to the document root, accessible names for icon buttons and radiogroups, labels for every input and the ticket amount, a non-submitting Review button, tabular numerals, the Buy/Sell selected mapping, a keyboard-visible focus indicator, a selected chip that keeps its selected background on hover, and disabled skeleton/spinner animation under reduced motion.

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

Open `http://localhost:3000/design-system`. Use the Light/Dark selector, `?theme=dark`, `?trade=sell`, `?pct=50`, `?focus=ds-focus-primary`, or anchors such as `#ticket` and `#states`.

## Limitations and deviations

- Dark mode is specimen-only. There is no global theme switch, persistence or OS activation in this milestone.
- The specimen is development-only and returns 404 in production; it has no navigation entry or deployment. Its client chunk is still emitted in the production build, but it contains presentational code and illustrative copy only, with no secrets, data access or execution path.
- Existing pages were not restructured. Generic buttons and inputs were not mechanically replaced, to avoid changing page composition or behavior; integration is limited to the shared focus color and skeleton tokens. Skeleton and focus integration is covered by tests and the specimen focus capture; no separate existing-page loading/focus screenshots were taken.
- The 1px inset selected-state ring is a deliberate WCAG 1.4.11 adjustment and is flagged for Human Owner visual acceptance. The selector track itself remains borderless and shadow-free.
- The TradingView widget may render empty in an offline harness; this is existing behavior and unrelated to this milestone.
- The 12 high dependency findings remain under the approved temporary development exception and are not claimed as resolved.
- This branch remains an unmerged Draft PR. It has no auto-merge, no ready-for-review transition and no merge.
