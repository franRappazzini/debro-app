# DeBro Direct integration evidence — H3B

The section "RPC configuration fix" below is the current run (issue #58, branch
`dev3-fix-privy-devnet-rpc`). Earlier H3B foundation evidence is retained for
comparison and was produced on branch `dev3-feat-direct-integration-foundation`
from `dev3` head `7c75c81d94d11f4ba0845771f9b7742d7d59a732`.

## RPC configuration fix (issue #58) — current results

### Commands and actual results

Host Node `v24.22.3` / npm `11.19.1` (repository declares Node 26; CI uses Node 26).

| Check | Result |
| --- | --- |
| `npm ci` | Pass; 922 packages installed, pre-existing ESLint peer and Reown postinstall warnings retained; audit exception untouched |
| `npm run lint` | Pass, no errors |
| `npm run typecheck` | Pass (`next typegen && tsc --noEmit`); root Kit 5 RPC clients satisfy Privy's `solana.rpcs` type |
| `npm test` | Pass, 156 tests (new env validation, provider config, embedded signing, server endpoint use, setup state, failure isolation) |
| `npm run build` (no RPC env) | Pass; offline CI build is unaffected. `/debro-direct` remains Partial Prerender |
| `NEXT_PUBLIC_*_RPC_*=… npm run build` | Pass; build-time public env inlining produces the same route output |
| `DEBRO_AUDIT_CONTEXT=dev3 node scripts/security/audit.mjs` | Pass; same 12 accepted high findings, 0 critical, expiry unchanged |
| `NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL=… NEXT_PUBLIC_SOLANA_DEVNET_WS_URL=… node scripts/check-debro-direct-devnet.mjs` | Pass via the configured endpoint; genesis hash `EtWTRABZa…oxPkrZBG`, market/mints unchanged, 279-byte unsigned v0 with a single zeroed signature slot, nothing sent |

### RPC and signing evidence

- `PrivyProvider` receives Kit 5 `createSolanaRpc(HTTPS)` and
  `createSolanaRpcSubscriptions(WSS)` under `config.solana.rpcs["solana:devnet"]`
  only when both public variables are valid. The existing Devnet external-wallet
  configuration is preserved; no Mainnet key or endpoint is added.
- Invalid/missing variables omit `rpcs`, disable "Prepare and sign without
  broadcasting", and show an inline unavailable message. The adapter independently
  refuses to call Privy when configuration is invalid, so the previous
  `No RPC configuration found for chain solana:devnet` exception cannot reach React
  rendering.
- The isolated server-side Kit 8 client uses the same validated HTTP variable;
  `DEVNET_RPC_URL` from the SDK is no longer used by the app, and no endpoint is
  returned in API responses or DTOs. Genesis hash validation still rejects any
  endpoint that is not Devnet.
- Signer mismatch, unsupported network, missing capability, RPC/prepare failure,
  user rejection and malformed wallet responses produce inline outcomes. Wallet-
  scoped state, the exact-signer check and the explicit user trigger are unchanged.
  No send, simulate, confirm or cryptographic-verification claim was added.

### Browser validation

Orca built-in browser against a production build on localhost with the synthetic
CI Privy app ID (`coffline00000000000000000`) and public Devnet endpoints:

- `/debro-direct` → 200; live market/order data rendered; no
  `Privy signTransaction was called…` text and no raw onboarding JSON; console had
  **no errors** (only the expected synthetic-app-ID warning in the unconfigured run).
- Configured screenshot: [`rpc-configured-desktop.png`](screenshots/rpc-configured-desktop.png)
- Without RPC variables the page renders a clear "Devnet data is unavailable"
  state with no React crash: [`rpc-unconfigured-desktop.png`](screenshots/rpc-unconfigured-desktop.png)
- The missing-configuration button/error path is additionally covered by a
  component test, because the same variable drives server reads and client config.

### Not performed

No real Privy credentials, Dashboard, OTP, private key, Mainnet endpoint, faucet,
broadcast, confirmation or Ed25519 verification was used. A real embedded-wallet
signature was **not** obtained in this environment; the exact Privy signing call,
response shape and rejection classification are covered with mocked official hook
boundaries, and live owner validation against the Vercel Preview environment with
both variables configured remains required.

## Commands and actual results (foundation run)

Host Node `v24.22.3` / npm `11.19.1` (repository declares Node 26; CI uses Node 26).

| Check | Result |
| --- | --- |
| `npm ci` (after deleting `node_modules`) | Pass. 922 packages added; existing ESLint peer warnings and unapproved Reown postinstall warning retained; no scripts approved. |
| `npm run lint` | Pass, no errors |
| `npm run typecheck` | Pass (`next typegen && tsc --noEmit`) |
| `npm test` | Pass, 133 tests (SDK/wallet/wire tests, unverified-signature classification, wallet state isolation and React Strict Mode panel lifecycle) |
| `npm run build` | Pass. `/debro-direct` is Partial Prerender; both new API routes are dynamic. Existing `/`, `/login`, `/design-preview` routes still build. |
| SDK source build at pinned commit | `npm ci`, typecheck, 95 tests passed (2 Devnet opt-in skipped), build and IDL verification passed |
| `npm run verify:idl` (SDK) | Pass; IDL SHA-256 `07a9049734e077c8dce1b07663fbf138dc34e147a0459823972607f78aaed843` |
| `DEBRO_AUDIT_CONTEXT=dev3 node scripts/security/audit.mjs` | Pass; exactly 12 accepted high findings, 0 rejected, 0 critical; unchanged exception expiry `2026-12-24T00:00:00Z` |
| `node scripts/check-debro-direct-devnet.mjs` | Pass; see `devnet-read.json` |

GitHub Actions on the original draft PR commit passed both the documentation and
the lint/typecheck/tests/build/audit jobs. Final-review corrections are recorded
in the PR description with their own commit and CI status.

## Live Devnet reads

`devnet-read.json` records a read-only run against `https://api.devnet.solana.com`
with genesis hash `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`:

- Market: `976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8`; program
  `debNap92avBR7XyNqzy59U78UsE62bjzcAThWRwFvRk`; base/quote mints and SPL Token
  program verified; lot size `10000`; tick `100`; 6/6 decimals; version 1; bump 255.
- Orders: zero open bid/ask orders at check time (clear empty state in UI).
- Sample wallet `F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf`: both associated
  token accounts exist, with `999960000` dSTOCK atoms and `1000008500` dUSDC atoms.
- Unsigned v0: 279 bytes, version 0, one signature slot, all signature bytes zero,
  required signer exactly the sample wallet.

HTTP smoke checks against the production server on port 3100:

- `/`, `/login`, `/design-preview` → 200; `/api/auth/session` → 401 without a
  session, unchanged.
- `GET /api/debro-direct/snapshot?wallet=<sample>` → 200 with live market data and
  both token balances; `wallet=bad` → 400.
- `POST /api/debro-direct/prepare` with `operation=onboard` on an already-onboarded
  maker → 400 `MAKER_STATE_ALREADY_EXISTS` (fail closed).
- `POST /api/debro-direct/prepare` with `operation=demo-bid` → 200, 470-byte
  unsigned v0 wire bytes, one zeroed signature slot, exact sample signer. No send.
- `operation=trade` → 400 (allow-listed operations only).

## Screenshots

Captured with Orca's built-in browser against the production build using the
synthetic CI Privy app ID (no live login). The wallet panel therefore shows the
neutral session-loading state; market and order data are live Devnet reads.

- [`integration-page-desktop.png`](screenshots/integration-page-desktop.png) — 1440×900 viewport
- [`integration-page-full.png`](screenshots/integration-page-full.png) — full page
- [`integration-page-mobile.png`](screenshots/integration-page-mobile.png) — 390×844 mobile viewport

## Not performed

No Mainnet access, deployment, domain changes, faucet, minting, transaction
broadcast, private key or authority wallet use, Privy Dashboard login, production
secret access or audit-policy change was performed. Live wallet signing with real
credentials remains owner-gated.

## H3D demo-token faucet (issue #60) — disabled-by-default evidence

### Commands and actual results

| Check | Result |
| --- | --- |
| `npm ci` | Pass; pre-existing peer/postinstall warnings unchanged |
| `npm run lint` | Pass, no errors or warnings |
| `npm run typecheck` | Pass (`next typegen && tsc --noEmit`) |
| `npm test` | Pass, **180 tests** (added env gates, access, amounts, policy/replay, inventory, reconciliation, service failures, UI states and H3C corrections) |
| `npm run build` | Pass; `/debro-direct/demo-tokens` is Partial Prerender, both faucet routes are dynamic |
| `DEBRO_AUDIT_CONTEXT=dev3 node scripts/security/audit.mjs` | Pass; same 12 accepted high findings, 0 critical, expiry unchanged |
| Live read-only mint inspection via configured Devnet RPC | Pass, genesis `EtWTRABZa…oxPkrZBG`; both mints SPL Token, 6 decimals, supply `2000000000`; correctly decoded COption authority `frannq65…Uys`, matching the ProgramData upgrade authority |
| Real `readFaucetInventory()` path against both deployed mints | Pass: `mintsVerified: true`, expected genesis, `inventorySufficient: true` and `solSufficient: true` for the sample wallet; malformed/incorrect account fixtures remain rejected |
| `getTokenLargestAccounts` inventory query | HTTP 429 rate-limited; exact remaining holder inventory not enumerated (reported, not guessed) |

### SPL mint decoder correction

`decodeMintAccount()` now reads the standard 82-byte SPL Mint layout: 4-byte
COption discriminator plus 32-byte key at bytes 4–35 for the mint authority,
supply at 36–43, decimals at 44, initialized at 45, and a second COption plus
key at 46–81 for the freeze authority. Absent authorities, wrong discriminators,
wrong lengths, wrong program/decimals, zero supply and freeze authority all fail
closed. Regression tests use realistic base64 82-byte fixtures. The earlier
`4uQeVq2H…DDcDcDz` value was an artifact of the incorrect byte offset, not a
deployed authority.

### Disabled behavior

- `GET /api/debro-direct/faucet/status` → `{"available":false,"reason":"disabled","amounts":[{"amount":"2"},{"amount":"20"}],"cooldownHours":24}`.
- `POST /api/debro-direct/faucet/claim` with a valid address → **503 `{"error":"disabled"}`**; no authentication, store, RPC or payout path was reached.
- `evaluateFaucetEnv` returns `disabled` with no variables, `owner-approval-missing` without the exact approval value, `configuration-invalid` for the known authority/program/mint as distributor, and `claim-store-unavailable` even when every variable is set.
- Source scans across all faucet modules and routes found no `signAndSendTransaction`, `sendTransaction`, `requestAirdrop`, `confirmTransaction`, `process.env…DISTRIBUTOR_KEY` or Mainnet reference. No wallet was funded and no Devnet transaction was sent by automated tests.

### Browser validation

Orca built-in browser against the production build with the synthetic CI app ID and public Devnet endpoints:

- `/debro-direct/demo-tokens` → 200; shows connected-wallet card, current balances, fixed amounts 2 dSTOCK / 20 dUSDC, explicit "distribution is not active" state and the fictional-token/SOL guidance. No raw JSON, transaction object or diagnostics.
- "Get Demo Tokens" is natively **disabled** in the DOM; refresh is the only enabled button. The `Demo tokens` nav item is active on this route and links back to Market. Console had no errors (only the expected synthetic-app-ID warning).
- Balance reads use explicit loading, success and failure states. A failed read shows an inline error with a working "Retry Devnet read" action; wallet-scoped entries and stale-request checks are preserved. Covered by a component test with a failing then succeeding fetch.
- Desktop: [`faucet-desktop.png`](screenshots/faucet-desktop.png) · Mobile 390×844: [`faucet-mobile-390.png`](screenshots/faucet-mobile-390.png)

### Not performed / blocker (H3D-1)

No dedicated distributor wallet exists yet. No mint/upgrade authority key was accessed or imported. At H3D-1 there was no persistent claim store or migration, so durable idempotency/limits/reconciliation could not be activated without Owner-approved infrastructure; this is the blocking condition reported in that PR. No Owner approval was requested or granted by an agent, and no tokens were transferred, airdropped, simulated or broadcast. Live activation steps remain with the Human Owner.

## H3D-2 evidence — durable claim storage

### Real PostgreSQL concurrency verification

A disposable local PostgreSQL 16 cluster (loopback only, throwaway database
`debro_faucet_test`) ran `tests/debro-direct-faucet-postgres.test.mts`: **12/12
tests passed**. Coverage included migration schema/index/constraint checks,
idempotent re-application, insert/retrieve/update, duplicate and conflicting
keys, 10 concurrent different-key requests from one wallet (exactly one
reservation), 30 concurrent distinct wallets against the 25-claim global budget
(exactly 25 reservations), wallet cooldown, per-wallet/per-user caps, rejection
of caller-supplied timestamps that would bypass the cooldown, rollback after an
injected insert failure with the lock released afterwards, and pending
reservation retention without automatic retry. The test module refuses to run
against any non-loopback host or a database name outside the disposable test
prefix, so it cannot touch a Neon branch. CI gains a `postgres:16` service job
for these checks; the ordinary test job skips them when no test database is
configured.

### Fail-closed configuration checks

`tests/debro-direct-faucet-database.test.mts` passed all 7 tests: missing and
malformed configuration, TLS requirements, no credential echo in errors,
dedicated server-only variable, additive migration content, no connection
string in tracked source/docs, disabled public endpoint, and connection failure
without an in-memory fallback. The public claim route still passes `store: null`
and the activation gate remains in place; no migration was executed against any
Neon branch.
