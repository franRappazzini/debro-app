# Temporary Privy dependency exception

Status: Human Owner explicitly authorized the development-only Zod risk on
2026-11-24. Activation requires Owner review and **manual merge** of the governance
PR for [Issue #29](https://github.com/franRappazzini/debro-app/issues/29).
Authentication implementation starts afterward on a fresh branch from updated
`development`. This document does not claim that integration is implemented.

## Scope and lifetime

- Sole advisory: [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5),
  Zod constrained-collection memory exhaustion. Prior investigation is retained in
  [Phase 1B.1](../spikes/phase-1b1/README.md); no new reachability claim is made.
- The prepared `feat/privy-solana-auth` commit `d7159465` adds the official React
  3.52.1 and Node 0.42.0 SDKs plus Kit 8.6.0 and memo/system/token packages.
  Preserve that preparation and the completed Phase 2B UI.
- The reviewed audit contains 12 high package findings caused by this one advisory,
  including Reown/WalletConnect propagation and the previously identified
  CDP/abitype branch. Exact causes, installed paths and versions are recorded in
  [the policy](privy-zod-exception.json). This is not a package-name blanket waiver.
- Kit 5 root peer resolution rehoists Reown's unchanged vulnerable Zod 3.22.4
  from `node_modules/@reown/appkit-wallet/node_modules/zod` to
  `node_modules/zod`. The narrow policy tracks this exact path change; it does
  not approve any new advisory, Zod version, package, or extra vulnerability.
  This security-policy change requires Human Owner review/manual merge, and the
  regenerated lockfile and live npm audit must be validated together.
- Proposed expiry: **2026-12-24 00:00 UTC** (30 days). The checker fails these
  findings at expiry. The Owner reviews this bounded lifetime with this PR;
  renewal or broader findings require a separate explicit decision and manual PR.
- The Human Owner explicitly authorized extending the existing exception to local
  development and normal CI targeting/running `gecko` on 2026-12-01. It also
  applies to normal CI targeting/running `development`. PR heads containing
  `dev3` remain strict for both base branches.
- For C3.2, the Owner approved the same exact graph for the protected, Owner-only
  `gecko-mainnet` Preview. The canary context checks the app environment,
  Vercel Preview, exact Git ref and the deployment coordinator's protection
  attestation. Confirm actual Vercel access protection separately before
  setting the attestation. Staging, production, dev3 and participant access
  retain strict auditing. This exception grants no signing or financial authority.
- Owner: Human Owner. Removal: adopt supported patched dependencies, rerun the
  complete audit and integration checks, then remove the exception in a manual
  governance PR. Disappearing findings do not fail the checker or require keeping
  vulnerable versions installed. Review on dependency changes and before expiry.

## Controls and remaining gates

`node scripts/security/audit.mjs` runs the complete `npm audit --json`, including
development/optional dependencies. The default context is strict. Local approved
development checks use `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs`.
CI assigns that context to normal `development` and `gecko` checks and the
offline `gecko-mainnet` PR and push checks. PR heads containing `dev3`
retain strict auditing. Offline checks use synthetic authentication fixtures
and grant no deployment authorization.
The Owner-only build uses `DEBRO_AUDIT_CONTEXT=gecko-mainnet` and
`DEBRO_CANARY_AUDIT_ACCESS=protected-owner-only` after completing the
[runbook](GECKO_MAINNET_RUNBOOK.md). High/critical findings
must match the reviewed policy; critical escalation, changed causes/paths/versions,
audit failures or malformed reports fail closed. Lower severities remain reported,
matching the existing high-severity threshold. Raw `npm audit --audit-level=high`
continues to fail with the accepted findings; the tool does not claim a clean audit.

Policy/checker/tests and workflows are covered by both manual-merge safety gates.
No automatic merge is authorized for this PR. No audit disable flag, SDK patch,
forced Zod override or ignored unrelated advisory is introduced.

The prepared Kit 8 root differs from the historical Kit 5 candidate and does not
satisfy Node SDK 0.42.0's optional `@solana/kit ^5.1.0` peer. Strict installation
also fails on existing ESLint 10/plugin peer ranges; ordinary CI installation must
be checked independently. This exception grants no peer-compatibility waiver.
Resolve/report affected SDK use before integration; do not force or silently bypass
an install gate. Combined runtime/hydration and live session behavior remain unproven.

## Owner-managed development configuration

Agents must not navigate to or log into the Privy Dashboard. Before the integration
needs credentials, ask the Owner to configure an isolated **development** Privy app
and these variables in the repository-root `.env.local` (git-ignored), or the secure
environment-variable store for the development workspace:

| Variable | Classification | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_PRIVY_APP_ID` | Public identifier | Official React SDK app selection; also usable by the server |
| `PRIVY_APP_SECRET` | Server-only secret; never `NEXT_PUBLIC_` | Official Node SDK authenticated app client |

If the Owner's app uses a specific app client, additionally configure
`NEXT_PUBLIC_PRIVY_CLIENT_ID` (public identifier). Confirm the app-client, allowed
localhost origin/callback and supported cookie/session settings with the Owner;
do not invent them. Confirm approved Web2 methods (email/Google only if approved)
before enabling them. Wallet configuration must remain Solana-only.

Do not paste secrets, passwords, private keys, OTPs or access tokens into chat.
Never print/read back `.env.local`, log credentials or commit environment values.
CI governance checks require no Privy credentials. Ask the Owner to perform any
interactive mailbox/Google/OTP step during later live validation; pause only the
affected test when configuration or interaction is unavailable.

## Acceptance and excluded scope

This slice records authorization and tests a narrow audit control. Evidence must
include actual install, lint, typecheck, tests, build and GitHub CI results, plus
negative cases for unrelated findings, expiry, strict context and audit errors.

Login/logout, restoration, protected pages/APIs, invalid/expired sessions and user
isolation belong to the next implementation PR after manual merge. Use official
SDK verification/session APIs and minimal adapters; no custom JWT verifier or
replacement sessions. This PR includes no authentication code, wallet signing,
Jupiter, trading, balances, Mainnet transactions, deployment or Phase 2B redesign.

## Validation evidence — 2026-11-24

Node 26.13.1 / npm 11.20.0, prepared lockfile unchanged:

| Check | Actual result |
| --- | --- |
| `npm ci` | Pass; existing ESLint peer warnings and unapproved Reown postinstall warning retained; no script approval added |
| `npm run lint` | Pass |
| `npm run typecheck` | Pass |
| `npm test` | Pass, 40 tests including 5 security control tests |
| `npm run build` | Pass, 37 existing pages generated; SDKs are not yet imported by app code |
| Development-context audit checker | Pass, exactly 12 accepted high findings; zero unrelated findings |
| Default strict audit checker | Expected exit 1, all 12 high findings rejected |
| Strict-peer install dry run | Fails on existing ESLint/plugin ranges; not bypassed or treated as compatibility proof |
| Foundation Markdown checks / `git diff --check` | Pass |

GitHub CI is recorded on the linked governance PR. Live authentication/session,
SSR/hydration with PrivyProvider and user isolation have not been tested because
implementation is gated. No Dashboard, secrets or interactive login were accessed.
