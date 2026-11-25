# DeBro Direct integration evidence — H3B

All evidence below was produced on branch `dev3-feat-direct-integration-foundation`
from `dev3` head `7c75c81d94d11f4ba0845771f9b7742d7d59a732`.

## Commands and actual results

Host Node `v24.22.3` / npm `11.19.1` (repository declares Node 26; CI uses Node 26).

| Check | Result |
| --- | --- |
| `npm ci` (after deleting `node_modules`) | Pass. 922 packages added; existing ESLint peer warnings and unapproved Reown postinstall warning retained; no scripts approved. |
| `npm run lint` | Pass, no errors |
| `npm run typecheck` | Pass (`next typegen && tsc --noEmit`) |
| `npm test` | Pass, 130 tests (SDK/wallet/wire tests plus final-review regression tests for unverified-signature classification and wallet state isolation) |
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
