# Privy login-first authentication

Work for [Issue #31](https://github.com/franRappazzini/debro-app/issues/31), based on
`development` after Owner manual merge of governance PR #30 (`f34ccfe6`). Dependency
preparation is preserved; no Phase 2B implementation is repeated.

## Behavior and boundaries

- Official React provider permits email, Google and external Solana wallet login,
  Solana-only wallet UI, automatic
  Solana embedded-wallet creation for users without wallets and no Ethereum wallet
  creation. External Solana chain is explicitly Devnet. No transaction signing, balances,
  RPC, Jupiter, trading, funding or Mainnet execution code is added. The official
  `toSolanaWalletConnectors({shouldAutoConnect: false})` registers Solana Wallet
  Standard discovery without automatic connection prompts. The wallet list
  includes Privy's named Solana options, all detected Solana wallets, the
  WalletConnect registry filtered by `solana-only` for additional supported wallets. This supports additional wallets rather than a closed brand allowlist.
  No Ethereum-detection or standalone Ethereum QR entry is offered. Multichain wallet
  brands are used through their Solana connector only. Privy owns the ownership
  challenge/sign-in-message verification and issues the same app session; a bare
  wallet connection never grants broker access.
- `/` and `/login` are public login/recovery entries. Privy owns login, persistence,
  token refresh, OAuth callbacks and logout. Unresolved sessions show a neutral
  state. A valid server-verified cookie redirects to the broker without rendering
  the login card. Callback parameters are consumed by the SDK on the public entry;
  they do not grant access to protected data.
- Each `/design-preview` page and asset metadata verifies the SDK's `privy-token`
  cookie independently, before its RSC content is returned. The layout separately
  verifies its shell. Cookie presence, client readiness and routing are insufficient.
  Request reads sit behind Suspense; neither identity nor authorization is cached
  across requests. The server adapter returns only user ID, session ID and expiry.
- `GET /api/auth/session` independently verifies cookie or explicit bearer with
  the official Node SDK. A supplied invalid bearer does not fall back to a cookie.
  Returns only the current user's ID and expiry, `401` for unauthorized and `503`
  for missing configuration, always `private, no-store`. No supplied user ID is trusted.
- The account avatar opens sign-out controls. Logout hides the workspace immediately,
  calls Privy's logout and discards the entire document/router state. Failure keeps
  private UI hidden and offers retry. Client identity changes, expiry, focus and
  periodic session checks trigger recovery. BFCache documents are hidden on pagehide
  and reloaded on restoration. The existing broker UI and demo holdings remain intact.
- No DeBro token issuance, custom JWT verifier, refresh service, separate session,
  token cookie writer, provider router, transaction-signing adapter or user database is introduced.
  Built-in crypto signs synthetic test input only; all verification uses the SDK.

## Configuration and live testing

The Owner reports `.env.local` and Vercel environment configuration complete and
confirmed that the app's original “Don Descuento” branding belongs to the isolated
DeBro development app. Only public app/client identifiers reach the React provider;
`PRIVY_APP_SECRET` remains server-only. No environment files, secrets, passwords,
OTPs, access tokens or user records are printed or committed. No agent Dashboard
access, domain changes or deployment occurred. The approved original white logo
uses a navy surface in the app and SDK modal; its SVG geometry is unchanged.

Initial live email/Google initialization failed before authentication. Status-only
diagnosis found OAuth init returning 403 with an allowed-origin error. The Owner
added `http://localhost:3100` to the allowed origins and the local app was reloaded.
No Dashboard access or credential workaround was used. A subsequent retry still
returned `403 invalid_origin`. A presence-only configuration check found the exact
`NEXT_PUBLIC_PRIVY_CLIENT_ID` key unset locally: the build used the default client,
while the Owner had allowed the origin on a specific client. The Owner was asked
to set that public identifier securely. The Owner corrected the variable name;
presence and compiled-client matching were verified without displaying values,
then the local production build and server were restarted.

Live mailbox/Google steps must be performed by the Owner in the local app. Do not
paste codes or credentials into chat. The Owner completed email login. The browser session API returned 200; a fresh
server-rendered broker response contained the same verified identity and no login
card. Full document reload restored API 200 and the broker without login UI.
After navigation to Discover, avatar sign-out returned to login, API access became
401 and a fresh broker response contained only the redirect/neutral content.
Browser Back reauthorized to login with API 401 and no protected UI. The Owner then completed Google login; the server API returned 200 and a fresh
broker response contained the same verified identity with no login card. A full
reload restored the Google-authenticated workspace with API 200. No user IDs,
addresses, tokens or callback query strings were recorded. Offline assertions
remain separately labeled.

## Validation

Node 26.13.1 / npm 11.20.0:

| Check | Actual result |
| --- | --- |
| Lint | Pass |
| Typecheck | Pass |
| Unit tests | 44 pass, including official SDK identity/invalid/expired token verification, concurrent-user isolation, safe recovery destinations and login/wallet configuration |
| Production build with Owner-managed local configuration | Pass; provider SSR and client hydration work on Next 16.4.6 / React 19.3.0 |
| Built-app offline HTTP suite | 54 pass: unauthorized/invalid/expired/wrong-app/wrong-issuer/wrong-key/missing-session APIs; cookie/bearer precedence; no-store; protected HTML/RSC; alternating users; returning-user redirects with no login card |
| Local unauthenticated browser | Login card and official modal hydrate; email and Google controls present; no brokerage content |
| Development audit | Exactly 12 approved high findings accepted; zero unrelated findings; policy/expiry unchanged |
| GitHub CI | [Pass on initial implementation](https://github.com/franRappazzini/debro-app/actions/runs/45470394318), including all 54 offline HTTP checks |
| Live email | Pass, Owner completed email/code step; API 200 and matching server identity |
| Live restoration | Pass after full document reload; API 200 and no login card |
| Live logout / Back after logout | Pass; API 401, protected content absent, Back returns to login |
| Live Google | Pass, Owner completed Google flow; server identity matched, reload restored API 200 with no login card |

Run `npm test` for unit checks. `npm run test:auth:http` builds with **synthetic**
app credentials, starts an isolated loopback server on port 3199 and intercepts
only that fixture's public JWKS. All external fixture-server fetches are blocked.
The application has no fixture import, key override or test-mode authorization
branch. Tests exercise the real compiled server and SDK. The HTTP suite replaces
`.next` with a synthetic build: run `npm run build` before restarting the ordinary
local app. CI builds with the synthetic variables then uses `--skip-build` for
this suite, with no real Privy credentials. Existing lint/type/tests/build/audit
checks remain enabled. Workflow changes require Owner review and manual merge.

## Visual evidence

Inspected the login layout at [1280×900](login-desktop.png) and
[390×844](login-mobile.png): approved mark visible, no clipping or horizontal
overflow, readable copy and complete primary action. Screenshots contain only
the public login card, with no account data or login inputs.

## Limits

A full live token-expiry/refresh window was not observed during this run. Expired
token rejection is covered by official-SDK unit tests and the built-app HTTP suite;
live restoration evidence covers full document reloads with persisted sessions.

SDK 0.42.0 verifies app, signature, issuer, expiry and session claims but does not
return/enforce `app_client_id`. This slice claims app-level authorization only,
using an isolated app; it does not promise per-client server isolation. Privy owns
refresh/revocation semantics. Local logout is not proof of immediate revocation of
an already-issued access token; it can remain valid until provider expiry. No
longer-lived application session is created to hide this limitation.

The prepared Kit 8 root / Node SDK Kit 5 optional peer mismatch remains, alongside
existing ESLint plugin peer warnings. Auth-path runtime tests do not certify wallet
SDK interoperability. No forced installs, peer overrides or package changes are
made. The approved Zod advisory remains present and is temporarily accepted only
in development. No clean-audit, production-readiness or financial-execution claim.

## Solana wallet login follow-up

The Owner expanded the same unmerged PR to allow Solana wallet login alongside
email and Google, with only Solana wallets offered. The only permitted signature
is an explicit wallet-ownership sign-in message approved by the Owner. No private
key/seed export, transaction signing, on-chain submission or Mainnet activity is
part of this change. The existing server-side SDK verification remains the gate.

Updated local lint/typecheck, 44 unit tests, the production build and 54 offline
HTTP checks pass; dependency versions and the exact audit policy are unchanged.
The Owner requested configuration for all Privy-supported Solana wallets rather
than choosing a wallet for a live approval. Browser coverage follows Privy and
wallet capabilities: detected Wallet Standard extensions, mobile/in-app options,
and WalletConnect fallback. No claim is made that every wallet works in every
browser. No new environment variables or dependencies are required.

Desktop (1280×900) and mobile-size (390×844) browser inspection passed: email and
Google remain available, “Continue with a wallet” opens the searchable Solana
picker with named options and the additional registry wallets, no Ethereum/EVM
chain choice is offered, and there is no horizontal overflow. The unauthenticated
session API remains 401 while the picker is open. See [desktop picker](solana-wallet-desktop.png)
and [mobile picker](solana-wallet-mobile.png).

An ad hoc late-registration Wallet Standard fixture was not surfaced in this
hosted browser; it is not counted as successful extension-discovery evidence.
The fixture was removed by a full reload. No real external-wallet sign-in approval
or cross-browser/device matrix was performed. The Owner requested configuration
only; these remain validation limits, not claims of a completed live wallet test.
Final CI for this follow-up is recorded on PR #32.

Official setup references: [Solana external connectors](https://docs.privy.io/wallets/connectors/setup/configuring-external-connector-chains)
and [wallet-list configuration](https://docs.privy.io/wallets/connectors/setup/configuring-external-connector-wallets).
