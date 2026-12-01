# Authentication and 404 redesign evidence

Issue: [#126](https://github.com/franRappazzini/debro-app/issues/126).

## Login and Privy

The login screenshots are from the locally configured application:

- [Desktop login](login-desktop.png)
- [Mobile login](login-mobile.png)
- [320px login](login-narrow.png)
- [Sign-in error state](auth-error.png)
- [Privy modal](privy-modal.png)

The 320px login has 16px side margins and no horizontal overflow. The modal
rendered the original navy DeBro mark without a rectangle and showed email,
Google, and “Continue with a wallet” controls; the existing configuration
continues to restrict external wallet options to Solana. The modal was opened and
dismissed without completing sign-in; no credentials, user data, or wallet
approvals were used. The error screenshot shows the existing error
announcement after modal dismissal, not a completed authentication failure.

The installed Privy SDK exposes supported logo and accent customization, but no
supported typography or pill-geometry option. Those Privy defaults remain
unchanged.

## 404

- [Desktop](desktop.png)
- [Tablet](tablet.png)
- [Mobile](mobile.png)
- [Narrow 320px](narrow.png)
- [Short 320px viewport, naturally scrollable](short.png)
- [Browser measurements and scenario results](browser-results.json)

`node scripts/check-not-found-browser.mjs <Orca browserPageId>` passed all 16
scenarios using the isolated local fixture server. This covers unmatched top-level
and nested paths, existing missing-asset behavior, responsive dimensions,
centering, spacing, no overlap or horizontal overflow, the existing `/design-preview`
link, Tab/Enter navigation, the semantic focus outline, and authenticated and
unauthenticated fixture sessions. Both system color-scheme preferences retain the
application's light theme.

## Validation and limits

| Check | Result |
| --- | --- |
| `npm test` | Pass; 201 tests |
| `npm run lint` | Pass; 0 errors and 3 pre-existing warnings in `tests/portfolio-ui.test.mjs` |
| `npm run typecheck` | Pass |
| `npm run build` | Pass with local configured application settings |
| `npm run test:auth:http -- --serve-browser` | Pass; 93 offline HTTP checks using synthetic credentials and fixtures |
| `node scripts/check-not-found-browser.mjs <Orca browserPageId>` | Pass; 16 responsive, routing, visual, and keyboard scenarios |

The temporary fixture server and cookie were removed after browser capture.

The configured Privy modal was inspected locally, but no real email, OAuth, or
wallet sign-in was completed. Scripted keyboard navigation and focus styling
were verified; a foreground, physical-keyboard-only visual check was not
performed. No production service, deployment, or real user session was used.
