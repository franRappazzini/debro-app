# Broker UX refinement

Tracks [Issue #41](https://github.com/franRappazzini/debro-app/issues/41).

## Changes and boundaries

- Keep the server-authorized shell mounted during valid-session background verification. Focus and visible-document events share the in-flight check; route changes no longer restart it. Official Privy refresh, independent server authorization, expiry timers, immediate failure/account/logout barriers and BFCache conceal/reload remain.
- Public branded authentication skeleton and Home/Discover/Portfolio/Asset Detail skeletons contain no account or asset data. Page-level server authorization remains before private content.
- Asset Back and Refresh share a compact row, followed by metadata with an 8px gap and identity with a 24px gap. Discover and search use the compact metadata/action treatment. Refresh retains router transitions and mounted client state.
- Disabled Buy/Sell use the requested navy/red styling. Asset logos keep a fixed frame and name-initial fallback; successful images retain the existing provider.
- Excluded: authentication architecture, providers, wallets, balances, catalog business rules, security policies, transactions/signing, Mainnet, production and domain configuration.

## Local evidence

- Lint, typecheck and unit tests pass, including lifecycle tests executing the real BrokerSession component/effects with controlled SDK/network/browser inputs.
- Production build and 64 offline HTTP checks pass: official SDK verification, invalid/expired/mismatched credentials, HTML/RSC authorization, APIs, no-store, alternating identities and returning-user redirects.
- Development dependency audit passes under the existing Owner-approved exception: 12 approved high findings, no critical findings. No exception or dependency changes.
- Browser: 20 route/viewport checks across Home, Discover, Portfolio and Asset Detail at 320, 375, 390, 768 and 1280px. No document horizontal overflow or visible broken images. Table overflow stays inside its existing scroll container.
- Asset measurements: 13px text and 44px utility targets; 8px metadata gap; 24px identity gap; 44×44 logo fallback; equal-width 48px Buy/Sell, disabled, with exact navy/red/white colors.
- Screenshots in `screenshots/` use the built application and synthetic authenticated offline HTTP fixtures. TradingView is the existing informational external chart. These are UI evidence, not a live Privy session or balance/trading verification.
- The synthetic browser's SDK cannot authenticate with the real provider; valid-session background checks and failure cases are covered by controlled lifecycle tests, separately from this visual evidence.

## Live development verification

The Owner signed into `https://dev.debro.finance` in the test browser. Verification of the changed deployment is pending CI/integration. Real mobile OS background/foreground and live expired-session recovery remain pending; viewport emulation and dispatched lifecycle events must not be described as physical-device evidence.
