# Broker UX refinement

Tracks [Issue #41](https://github.com/franRappazzini/debro-app/issues/41).

## Changes and boundaries

- Keep the server-authorized shell mounted during valid-session background verification. Focus and visible-document events share the in-flight check; route changes no longer restart it. Official Privy refresh, independent server authorization, expiry timers, immediate failure/account/logout barriers and BFCache conceal/reload remain.
- Public branded authentication skeleton and Home/Discover/Portfolio/Asset Detail skeletons contain no account or asset data. Page-level server authorization remains before private content.
- Home's skeleton uses the same 880px maximum content width as the final Home page, avoiding a sideways shift when authorization finishes.
- Asset Back and Refresh share a compact row, followed by metadata with an 8px gap and identity with a 24px gap. Discover and search use the compact metadata/action treatment. Refresh retains router transitions and mounted client state.
- Disabled Buy/Sell use the requested navy/red styling. Asset logos keep a fixed frame and name-initial fallback; successful images retain the existing provider.
- Excluded: authentication architecture, providers, wallets, balances, catalog business rules, security policies, transactions/signing, Mainnet, production and domain configuration.

## Local evidence

- Lint, typecheck and all 72 unit tests pass, including lifecycle tests executing the real BrokerSession component/effects with controlled SDK/network/browser inputs.
- Production build and 64 offline HTTP checks pass: official SDK verification, invalid/expired/mismatched credentials, HTML/RSC authorization, APIs, no-store, alternating identities and returning-user redirects.
- Development dependency audit passes under the existing Owner-approved exception: 12 approved high findings, no critical findings. No exception or dependency changes.
- Browser: 20 route/viewport checks across Home, Discover, Portfolio and Asset Detail at 320, 375, 390, 768 and 1280px. No document horizontal overflow or visible broken images. Table overflow stays inside its existing scroll container.
- Asset measurements: 13px text and 44px utility targets; 8px metadata gap; 24px identity gap; 44×44 logo fallback; equal-width 48px Buy/Sell, disabled, with exact navy/red/white colors.
- Screenshots in `screenshots/` use the built application and synthetic authenticated offline HTTP fixtures. TradingView is the existing informational external chart. These are UI evidence, not a live Privy session or balance/trading verification.
- The synthetic browser's SDK cannot authenticate with the real provider; valid-session background checks and failure cases are covered by controlled lifecycle tests, separately from this visual evidence.

## Live development verification

The Owner signed into `https://dev.debro.finance` in the test browser. [PR #42](https://github.com/franRappazzini/debro-app/pull/42) passed [CI](https://github.com/franRappazzini/debro-app/actions/runs/45600892503) and the existing workflow squash-merged it to `development` at `dfb91ec79bb1961a8720dd2ad60741ef984c3775`. Vercel deployment `dpl_B8VLJXv13T3CXB6iStZegW4iF4iu` reached READY, and the following checks ran against the updated development domain.

- Before the change: dispatching focus replaced the live shell while the server session endpoint returned 200. After the change: the exact shell, header and navigation DOM nodes remained mounted, with no visible authentication fallback, through Home → Discover → Portfolio → Home → Asset Detail.
- All five requested widths passed against the live asset page, including exact utility/action measurements, disabled trading buttons and no document overflow or visible broken images.
- Focus/blur and visible-document events preserved the current main element and scroll position. The foreground event also ran at a 390px mobile viewport. Browser lifecycle dispatch is simulated; it is not physical mobile app switching.
- Asset Refresh and global-search Refresh retained the shell. The open dialog retained its query and dimensions; Escape restored trigger focus. Back used in-app history; browser Back and Forward worked. Opening Asset Detail in a fresh tab and pressing Back used Discover as the fallback.
- A live navigation displayed the Discover sectional skeleton while retaining the authenticated header/navigation.
- In a separate test tab, one session-check request was deliberately given an invalid synthetic bearer. The real server returned 401; the private shell was removed and the document was concealed on pagehide. Recovery reauthorized the unchanged valid cookie, returned to Discover and produced a 200 session response. No user credentials, cookies or provider configuration were modified. This checks rejection/recovery, not natural live token expiry.
- `live-results.json` records 24 navigation/lifecycle/viewport/dialog checks, followed by the separate fallback and rejection/recovery results. `screenshots/live-asset-1280.png`, `live-asset-390.png` and `live-trade-390.png` show the real updated development UI. No account menu or user identifiers are included.

Remaining limitations: physical mobile OS background/foreground, natural live token expiry and actual browser-selected BFCache restoration were not exercised. Signed expired tokens and BFCache conceal/reload behavior pass in the offline HTTP/component suites. These limits remain explicit rather than being counted as live-device passes.
