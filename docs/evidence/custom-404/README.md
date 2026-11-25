# Custom 404 validation — dev3

Issue: [#62](https://github.com/franRappazzini/debro-app/issues/62).

The root native `not-found.tsx` uses the existing English catalog, theme tokens,
Arial stack and unmodified horizontal SVG mask. Valid page entry points live in
an application route group so unmatched URLs render without the authentication
provider. Valid routes retain the shared provider and server authorization.
Broker shell rendering follows a fresh-catalog existence check for asset URLs;
stale snapshots and provider errors cannot establish absence. Client catalog
refreshes use native `notFound()` only for confirmed absence as well.

Top-level and nested unmatched URLs return HTTP 404 and `noindex`. Asset absence
is checked at request time, so Next.js may stream HTTP 200 followed by its native
not-found boundary and `noindex`. No successful replacement error route or
automatic redirect was introduced. The 404 renders while the synthetic Privy
client cannot initialize a real authenticated session.

## Checks

Node 26.13.1; isolated install from the branch lockfile; synthetic credentials and
offline issuer/RPC/JWKS fixtures only.

| Check | Result |
| --- | --- |
| `npm ci` | Pass; existing peer/postinstall warnings retained |
| `npm run lint` | Pass |
| `npm run typecheck` | Pass |
| `npm test` | 187 passed |
| Synthetic `npm run build` | Pass |
| `node scripts/check-auth-http.mjs --skip-build` | 95 passed |
| Same HTTP checks with `DEBRO_OFFLINE_CATALOG_MODE=error` | 95 passed; outage is not a 404 |
| `DEBRO_AUDIT_CONTEXT=dev3 node scripts/security/audit.mjs` | Pass under existing exact 12-finding exception; expires 2026-12-24 |
| `node scripts/check-not-found-browser.mjs <page>` | 16 scenarios passed |
| Foundation documentation and `git diff --check` | Pass |

The browser checks cover authenticated (synthetic server-verified session) and
unauthenticated top-level, nested and missing-asset URLs; exact copy/title; one
interactive element; dimensions, centering, spacing, logo geometry, no shell,
overflow or overlap; Tab/Enter home navigation; and the existing focus-visible
outline rule. The background browser does not activate OS keyboard focus, so a
foreground keyboard-only visual focus check remains manual. The existing app is
light-only; both OS color preferences retain that theme without new colors.

Screenshots: [desktop 1440×900](desktop.png), [tablet 768×1024](tablet.png),
[mobile 390×844](mobile.png), [narrow 320×568](narrow.png), and
[short 320×280, full scrollable page](short.png). Raw measurements and results:
[browser-results.json](browser-results.json).

Live Privy login/logout and authenticated client readiness require an existing
Owner-controlled session and remain manual. Official SDK server verification,
valid public/protected routes, invalid sessions, HTML/RSC isolation and the
existing home/login redirect behavior passed with offline fixtures. No wallet
signing, transaction execution or live market-data validation was performed.

Excluded: dependencies, environment configuration, provider configuration,
database, institutional site, trading logic, security policy and deployment
changes. GitHub CI/merge state is recorded on the PR; no production deployment
was created or triggered.

Branch-specific difference: the existing Direct and demo-token pages and layout also move into
the application route group, retaining their shared Privy context and skip link.
Its public routes pass additional offline HTTP checks. Wallet/signing logic
is unchanged. The Owner explicitly requested manual merge for this PR; it is
kept draft so the branch auto-merge workflow cannot merge it.

The dev3 base advanced to 07b21df8 during validation. Its new demo-token page and
DirectNav are retained under the same shared provider; all new faucet logic,
configuration and tests remain unchanged. Validation was repeated on this base.

The normal brokerage and asset route groups re-export the existing client error
recovery component, retaining its retry behavior. The 404 component, stylesheet
and shared asset boundaries match the development implementation; all four
required viewport measurements match across the independently tested branches.
