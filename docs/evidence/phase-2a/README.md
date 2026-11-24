# Phase 2A — visual review

Status: awaiting Human Owner visual approval. The implementation PR must remain a draft until approval; this is not an approved product design or production broker.

## Review the prototype

Run `npm run build` and `npm run start`, then open `/design-preview`. The existing `/` development placeholder is preserved. The preview contains only six explicitly fictional assets and local interactions; it makes no market, identity, wallet or trading requests. It is publicly accessible synthetic content with `noindex, nofollow`, not an authentication boundary. The future broker remains login-first.

Full-page browser captures from the production build (CSS viewport sizes; captures use the browser's native pixel density):

- [Desktop — 1440 × 900](desktop.png)
- [Mobile — 390 × 844](mobile.png)
- [Small mobile — 320 × 740](small-mobile.png)

## Visual decisions for approval

- Navy `#141B3D` header with the unchanged official horizontal white wordmark, a visible Discover selection, and disabled future navigation.
- White content on a subtle neutral canvas, system sans-serif typography, restrained semantic colors, 3px corners and compact rows. Prices use tabular numerals and right alignment; signed changes convey direction in addition to color.
- Desktop navigation stays on one row. Mobile uses a second navigation row and a two-column asset list, with sector beneath the symbol and day change beneath price. Long names wrap rather than truncate or force horizontal scrolling.
- A prominent demonstration banner and sample-value labels distinguish the prototype from live market information. Search, two representative sector filters and name sorting demonstrate interaction states without expanding into a complete Discover implementation.
- Scoped CSS tokens and namespaced selectors keep this first slice small. Existing i18n catalogs provide all text, accessibility labels, plural result counts and locale-aware currency/percent formatting. The server-rendered route has one client interaction boundary.

Please approve or request changes to the header/wordmark scale, typography and row density, mobile navigation/table treatment, and demonstration-label prominence.

## Verification

Validated with Node.js 26 and the existing dependency lockfile:

| Check | Result |
| --- | --- |
| `npm run lint` | Pass |
| `npm run typecheck` | Pass |
| `npm test` | Pass — 20 tests |
| `npm run build` | Pass — static preview route |
| `npm audit --audit-level=high` | Pass — zero vulnerabilities |
| Independent code/accessibility review | No outstanding blockers after strengthening control-border contrast |
| Browser render: 1440 / 390 / 320px | No horizontal overflow or clipped table cells; six visible fixture rows |
| Keyboard interaction | Skip link, search/clear, sector filters, sorting and reset verified; clear/reset restore search focus |
| Empty/result states | Case-insensitive symbol search, singular result, combined empty filter and reset verified |
| Browser console | No errors observed |
| Existing homepage | Exit returns to the original public placeholder with its original styles |

Text contrast checks exceed 6:1 for the principal secondary, navigation, positive, negative and banner text; input/reset borders exceed 3:1. Interactive targets are at least 44px in the tested viewports, with visible focus indicators. This is a focused browser/keyboard review, not a full assistive-technology or cross-browser accessibility certification.

Automated tests cover fixture filtering/sorting and immutability, i18n resolution/fallback/formatting/catalog validation, and byte-exact hashes of all three original SVGs. The truncated vertical-logo checksum in the brand documentation was corrected; no SVG was modified. No dependencies, lockfile, CI, governance, security or deployment configuration were changed.

CI and review status are recorded in the linked Issue/PR; successful checks do not authorize merging before visual approval.

## Intentionally deferred

Full Discover behavior, pagination, asset details, functional watchlists/portfolios, onboarding, authentication/sessions/wallets, charts, data integrations, financial operations and a full design system remain out of scope. There is no artificial loading state because fixture interactions are synchronous. Additional themes, cross-browser/screen-reader testing and decisions about removing or gating the synthetic preview before a production release are deferred.
