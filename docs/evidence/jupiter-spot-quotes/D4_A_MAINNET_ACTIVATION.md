# D4-A Mainnet activation evidence

The remote `gecko-mainnet` tip matched merged PR #157 at
`8c319ac43c3463bde514ae2390d7297c45ae712e` before implementation. The Owner
reported a Ready isolated Preview serving that SHA and a normal ticket reaching
Review order in approximately three seconds. The Owner's infrastructure
verification covered migrations 0001–0007, runtime quota grants, live planning
quota records, zero operations, reviews and holds, a pre-migration Neon backup
branch, and a migration rehearsal on a separate recovery branch. An independent
encrypted backup outside Neon and verified recovery remain prerequisites.
[Baseline PR](https://github.com/franRappazzini/debro-app/pull/157)

## Proposed policy

`gecko-mainnet-d4a-v1` is a frozen policy for the existing isolated Owner
identity, associated wallet, dedicated Privy app, Mainnet RPC and enrolled
database on the protected `gecko-mainnet` Preview. It becomes eligible only
with the exact policy selector, the protected Owner-only attestation, the pinned
integrated SHA and an explicit UTC window of at most 30 minutes. The existing
runtime verifies the Owner, selected wallet, wallet association, Privy app ID,
Mainnet RPC genesis and database enrollment. Prior policy versions retain
their inactive definitions. D4-B and D4-C require separate approval.

| Limit | D4-A |
| --- | --- |
| Purchase | One direct purchase of exactly 1,000,000 native USDC atoms for verified AAPLx |
| Sale | One direct sale of up to the purchase's actual finalized raw AAPLx credit and currently available balance, with fixed proceeds of at most 2,000,000 native USDC atoms |
| Combined quoted turnover | At most 3,000,000 USDC atoms |
| Claimed financial dispatches and unresolved operations | At most two claims for the version and at most one held operation across versions |
| Routing | Unrestricted initial discovery. Supported JupiterZ and managed-swap v0 direct purchases. Fixed-output JupiterZ v0 direct sale. |
| Funding and transfers | Preliminary funding, bounded continuation, deposits and withdrawals disabled |
| Slippage and price impact | 100 bps maximum slippage, 50 bps requote target, 150 bps maximum absolute price impact |
| Trading rate | 125 bps maximum reported rate |
| Network and setup | 18,000 lamports maximum network fee and 1,559,560 lamports maximum account setup deposit |
| User native consumption | 1,577,560 lamports maximum per transaction, 3,155,120 lamports maximum across the campaign |
| Evidence freshness | 30 seconds or an earlier applicable expiry |

The general execution limits are ceilings. The fixed-output sale requirement
is deliberate. The supported JupiterZ fill binds an output amount in the v0
message and the existing validator verifies that exact credit in both simulation
and reconciliation. Managed ExactIn orders protect a minimum output and permit
more credit on chain than the quote or simulation. The planner keeps the first
request unrestricted and may look for a compatible RFQ when a managed router
wins. Without an eligible RFQ, the sale is unavailable. Both purchase profiles
still use Jupiter managed execution.
[Jupiter Swap V2 order contract](https://developers.jup.ag/docs/api-reference/swap/order)

## Server enforcement

- The planner rejects any other buy input and skips the funding path. Review and
  execution checks reapply the exact-amount, asset, direct-leg and sale-profile
  policy to the verified order. The journal binds the policy digest and review
  commitment to the original message.
- An atomic reservation checks the same policy version's finalized purchase
  debit and raw credit, one purchase and one sale, sale proceeds, quoted
  turnover, and the sum of approved user native costs. Already claimed attempts
  count even if a reservation is released. An expired approval with no claim
  can be replaced. A wallet-wide unique index and journal checks preserve
  earlier holds, including unspent funding continuation budgets across versions.
- Startup verifies migrations through the valid unresolved and continuation
  indexes, validated managed-swap constraint, and quota table with runtime
  SELECT, INSERT and UPDATE access. Defaults leave financial switches off.
  Approval, reservation, signing and execution must all be enabled for a
  financial action within the authorized window.
- The existing sign-only message and signature checks, claim-before-dispatch
  compare-and-set, Jupiter request binding, and finalized RPC recovery are reused.
  A claimed or uncertain submission remains a recovery operation. A missing
  response, conflicting observation or exhausted scan cannot authorize a retry.

## Operational authorization

Follow the exact environment matrix and numbered [D4-A activation and shutdown runbook](../../security/GECKO_MAINNET_RUNBOOK.md#d4-a-owner-activation-and-shutdown).
The Owner must verify integrated SHA and CI, protection, enrollment, independent
encrypted backup and recovery, runtime grants, and finalized available funds
before opening the window. The Owner reviews and signs each leg separately.
Reconcile each against independently observed finalized effects, refresh
Portfolio, and disable financial capability at completion, on expiry, or at
the first stop condition. Preserve the journal and recovery checkpoints.

This draft prepares the policy. No live configuration, authorization window,
signature, submission, fund movement, remote database mutation, merge or
deployment was performed. Live D4-A route availability and settlement remain
to be verified only under a later Owner authorization.

## Verification

| Check | Result |
| --- | --- |
| `npm test` | 384 passed, two PostgreSQL tests deferred to the dedicated suite |
| `bash scripts/check-transaction-postgres.sh` | 87 passed against disposable local PostgreSQL |
| `npm run test:auth:http -- --skip-build` | 139 offline built-app HTTP checks passed |
| `node scripts/check-investment-browser.mjs <page>` | Orca normal ticket, protected planning (`--canary`), and execution/continuation (`--canary --execution`) fixtures passed |
| `npm run lint`, `npm run typecheck`, `npm run build` | Passed. The build used synthetic credentials and blank provider keys |
| Scoped dependency audits | Offline PR scope and synthetic Owner-only Preview scope passed with 12 approved high findings, zero critical, and the existing exception expiring 2026-12-24 UTC |
| Staged diff | Whitespace and credential-pattern checks passed |

D4-A fixture checks cover default-off configuration, exact policy selection,
isolated identity and environment checks, missing and expired authorization,
both purchase profiles, refusal to plan preliminary funding, missing schema
or quota grants, refusal to sell more than the finalized AAPLx acquisition,
the 2 USDC sale ceiling and 3 USDC combined quote, and old held or reserved
operations across policy versions. The PostgreSQL round trip submits each
synthetic leg once despite duplicate submit calls, rejects changed message
bytes, independently reconciles both legs, and rejects further purchases or
sales. It also verifies replacement after an expired approval with no claim.
The browser fixtures use intercepted planning and operation responses. The
D4-A financial bounds are exercised through deterministic RPC and execution
fixtures on the server, including PostgreSQL reservation and recovery.
