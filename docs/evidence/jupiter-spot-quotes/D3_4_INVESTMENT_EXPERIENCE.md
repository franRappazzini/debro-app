# D3.4 investment experience

Based on `gecko-mainnet` at `64f179d8861ff2a90674a273cb2a6340cdd273ff`,
the merge commit of PR #153. [D3.3 baseline](https://github.com/franRappazzini/debro-app/pull/153)

## Ticket

The normal buy and sell ticket uses the independently verified Jupiter planner
for the enrolled asset when planning is available. The indicative endpoint
projects customer-facing terms without creating a review, approval or hold.
The protected Preview retains the separate diagnostic response and controls.
A financial review prepares a separate exact order and requires explicit consent.
Legacy indicative quotes remain available to the other read-only assets.

The review displays one aggregate row for additional costs. A fully sponsored
packet shows **Additional fees · Free**. When additional native costs are
user-paid, the amount is a USDC equivalent from a fresh verified valuation.
The ticket uses USDC because the planner prices the native balance against USDC.
If the valuation is unavailable, the amount remains unknown. Embedded fees
are already reflected in the quote. The closed-by-default disclosure explains
the network costs, relevant account deposit and sponsorship. A preparation
debit is part of the USDC budget and includes any native balance retained after
the purchase. The deposit belongs to the user's token account.

For an eligible buy with user-paid costs, the planner can test one additional
amount within the existing 12-request ceiling. It uses the lowest of twice
the requested amount, the verified available balance and the policy cap.
The order must be larger, simulated, fully sponsored and fresh. The ticket
shows only the observed amount, and suppresses the suggestion at expiry.
The amount field remains under the user's control.

These are browser fixtures. The confirmation controls are disabled in the
read-only screenshots.

| Scenario | Screenshot |
| --- | --- |
| Fully sponsored direct buy | [Desktop review](d3.4/sponsored-buy.png) |
| Direct buy using existing balance | [Desktop review](d3.4/existing-balance-buy.png) |
| Sequential buy | [Mobile review](d3.4/sequential-buy-mobile.png) |
| Direct sale | [Mobile review](d3.4/sale-review-mobile.png) |
| Protected Owner diagnostic | [Mobile planning details](d3.4/investment-plan-mobile.png) |

## Consent and recovery

The first explicit confirmation commits to the reviewed funding message and
the parent terms stored in the same funding approval. The review digest includes
the parent ID, Owner, session, wallet, network, policy digest, asset and mint
scale. The committed bounds include the original USDC budget, exact funding
debit, minimum protected native credit, maximum funding debit, remaining budget,
asset minimum, maximum native costs including upfront exposure, setup conditions,
embedded-fee bound, slippage and price-impact policy and authorization deadline.

The server waits for independently verified funding finality and calculates
the remaining USDC from the actual debit. It obtains an unrestricted fresh
purchase quote, then verifies, simulates and commits to the exact new message.
The purchase must remain within its parent's bounds and use the same authenticated
session. A valid automatic continuation writes an approval that names the
parent consent and embeds the finalized funding evidence. A changed session
or an order outside the economic bounds returns a review for new consent.
The child uses its own immutable review, request ID, message digest,
deadline, journal row and atomic dispatch claim. The original conditional
purchase packet never enters signing.

The browser requests Privy sign-only signatures. In an active investment it
can continue after funding finality. Returning to the ticket restores the
journal state and requires an explicit **Resume investment** action before
asking for another signature. If an expired child was never claimed, the
next review can replace it without repeating the funding. A claimed child
continues through bounded reconciliation. An uncertain outcome retains its
hold. Users can decline when it is safe to do so and retain the native
balance acquired during preparation. Final results use reconciled debits
and credits and independently refresh holdings and the available balance.
When scaled mint evidence is unavailable at settlement display, raw units
are identified as unscaled.

Migration `0006_replace_unsubmitted_continuations.sql` replaces the index
that blocked new attempts after an expired unsubmitted approval. The new
index still includes every claimed child. The parent hold is accounted for
alongside transaction reservations under the existing account lock. The
runtime requires the new index only for an approved general execution policy.
[Migration prerequisites and rollback](../../security/GECKO_MAINNET_RUNBOOK.md#d34-bounded-investment-authorization)

## D4 controlled Mainnet activation

D4 requires a separate Human Owner decision for the exact integrated SHA,
reviewed inactive-policy successor, reviewed bounded consent and both
transaction profiles. Verify the protected Preview and its pinned SHA, isolated
enrollment, RPC genesis, exact AAPLx and native USDC mints, Privy project and
wallet association, and expected signer and transaction versions. Back up the
isolated journal, verify restore, apply migrations 0005 then 0006 as the migration
owner, verify grants and both reservation indexes, and rehearse recovery while
execution is off. The owner must explicitly authorize the wallet, funding
exposure, permitted pair, amount and time window, with no more than 10 USDC
buy capital, 0.25 USDC funding, one qualifying sale, and three dispatches under
the current proposal. Approval, reservations, signing and execution require the
reviewed policy and explicit controls. Deposits and withdrawals remain disabled.

First verify real direct sign-only compatibility and matching finalized RPC
encodings in the approved wallet. A separately scoped zero-native preparation
and purchase must establish both finalized economic outcomes and the child
approval provenance. Validate a supported sale only under authorized exposure.
Stop on conflicting evidence, preserve the journal and reservations, and follow
the incident procedure. D3.4 provides deterministic evidence only. Live
Privy behavior and Jupiter settlement remain D4 qualification work.
[Owner controls and incident procedure](../../security/GECKO_MAINNET_RUNBOOK.md)

## Verification

Local checks passed with 370 unit tests and two PostgreSQL suites skipped by
the default command, 78 tests on disposable PostgreSQL, and 139 offline checks
against the production build. Orca browser fixtures exercise the four reviews,
fee disclosures, suggestion expiry, keyboard and focus behavior, responsive
layout, and resumed funding with a changed-terms review and decline. Lint,
typecheck, the production build and the scoped audit passed. The audit reports
12 findings covered by the existing temporary Privy exception and zero
critical findings. Exact-head GitHub CI runs are attached to the draft PR.

The automatic two-leg execution evidence comes from PostgreSQL fixtures with
synthetic provider packets, fixture wallet signatures and independent RPC
responses. Browser fixtures use read-only or mocked application states.
Current compatibility remains limited to the enrolled asset and supported
transaction profiles. If an exact financial review expires before confirmation,
the user can refresh it and review the new terms. A submitted child requires
reconciliation or Owner recovery before any subsequent action. No live
migrations, deployment, transaction signing or broadcast occurred.
