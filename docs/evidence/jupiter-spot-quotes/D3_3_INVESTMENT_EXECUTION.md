# D3.3 investment execution

The implementation starts at merged PR #151 on `gecko-mainnet`, commit
`54f27605d11d9ff4feda523e68913318bde8fb1a`. D3.3 implements the execution
contract with fixture providers and an isolated local journal. Both committed
campaign policies are inactive. The deployment and protection settings and the
enrolled Preview infrastructure stay under the existing Owner runbook.
[Owner-only Preview runbook](../../security/GECKO_MAINNET_RUNBOOK.md)

## Review and routing

The financial review runs the general planner against current balances and mint
evidence and retains the selected order and its evidence server-side. The
read-only plan endpoint still projects an ineligible result without writing a
review or reserving funds. Financial review rejects conditional orders as
signable investment legs and rejects a smaller direct purchase when a user
requested the original amount. A zero-native wallet that receives only
quote-only or incompatible packets remains unavailable. The planner needs an
independently bounded upfront cost before it can recommend a conversion.

Jupiter Swap V2 starts each investment, funding and continuation request with
its unrestricted Meta-Aggregator. It retains the 12-GET cap per plan and stops
after throttling. A user-payable direct order can get one competing route at
the same input. A fully sponsored candidate wins with no reduction in protected
or expected output, or when an indicative SOL-to-USDC valuation covers the
loss in both measures and neither measure falls by more than 1%. Each candidate
must simulate and remain fresh. When valuation is unavailable, the comparison
requires the sponsored candidate to meet both output measures. Embedded trading
fees are already reflected in the output. An admissible direct candidate avoids
a preliminary conversion. The existing explicit-slippage fallback and
conversion sizing fit inside the same request budget.

Approved packet profiles are limited to the reviewed JupiterZ and managed
ExactIn envelopes with independent signer, account, fee and balance evidence.
The validator operates across liquidity markets. Dflow's missing enforceable
input bound and unverified commission, instruction or version variants fail
closed. Jupiter retains construction and managed landing authority over the
original order packet. [Swap V2 order and execute](https://developers.jup.ag/docs/swap/order-and-execute)

## Consent and one-shot dispatch

The existing review commitment binds Owner, session, wallet, network, policy
configuration digest, amount, both mints, maximum native costs, minimum output,
message, original provider request ID, quote deadline, blockhash bounds and leg
identity. The review ID identifies the approved journal leg. A continuation
also commits to its funding ID and original USDC budget. The server verifies
consent before creating the reservation. It rechecks mint scale, the verified
wallet association, actual balances and original-order simulation before
approval, signing and dispatch. A changed or expired review requires fresh
terms and consent.

The ticket uses Privy's sign-only adapter and the existing signature checks.
It independently reads the approved message, including the observed lookup-table
entries for managed v0, and ensures that only the wallet's slot changes. The
server checks the same message and all occupied slots cryptographically. The
journal atomically claims a submission before one `POST /swap/v2/execute` with
the original request ID and wallet-signed packet. A provider report is a
signature discovery hint. An ambiguous receipt or interruption keeps the
reservation held through expiry. [Execute contract](https://developers.jup.ag/docs/api-reference/swap/execute)

## Finalized reconciliation

The existing recovery path checks genesis, finality, the original message,
required signer ordering, valid signatures and the preserved submitted slots.
For managed v0 it verifies the independently resolved lookup keys against both
finalized encodings. The managed balance-effect commitment normalizes the
protected account identities, exact input debit, floor, and native effects
without committing to the simulated output credit. Settlement requires agreement
between the two indexed balance observations and revalidates the parsed
wallet-facing CPI, actual network fee and setup rent. A variable output may
settle at or above the authorized minimum. Other wallet token effects,
wrong costs or a subminimum credit leave the reservation held.

JupiterZ retains the stricter exact CPI and indexed effect commitments, including
the sponsored native credit and reviewed temporary wrap/refund flow. Settlement
records actual debit, credit and native costs for the general profiles. Only an
independently verified fee-only failure can settle a failed dispatch. A
duplicate or conflicting result cannot overwrite a finalized settlement.
Ambiguous signatures use the existing bounded finalized wallet-history scan
and durable compare-and-swap checkpoints. Missing evidence or an exhausted
scan preserves the hold for Owner recovery. [Finalized transaction RPC](https://solana.com/docs/rpc/http/gettransaction)

## Sequential funding and sales

1. Review and authorize the exact sponsored USDC conversion. Its exact debit,
   protected native credit and recipient are verified on the same eligible
   funding packet. The journal reserves the debit and signs and dispatches
   only that leg.
2. Wait for independent funding finality. The funding reconciliation records
   the actual USDC debit and native credit. The continuation refreshes wallet
   state at or after that finalized slot. The purchase budget is the original
   budget minus the finalized debit, using exact atoms.
3. Request a fresh unrestricted investment order at that remaining amount.
   The order must successfully simulate with the wallet's currently available
   native funds. A second conversion is unavailable. The ticket presents the
   new terms for separate consent and dispatches the purchase through the
   same journal only if consent and policy still permit it.

These are separate transactions. A finalized conversion remains the user's
funds when a fresh quote is unavailable, the market changes, the user declines
or the purchase fails. Explicit decline persists partial completion and can
release only an unclaimed purchase reservation. If a child is pending, it
must reconcile independently. A campaign cannot fund twice after a finalized
or unresolved conversion. The policy and its wallet-level lock serialize the
reservation decision, and the database uniquely links an authorized purchase
leg to its parent funding approval. An expired or declined unclaimed child can
release the hold without reopening the conversion. The ticket recovers pending
and settled leg states from the journal after refresh. It shows conversion debit,
indicative setup and network costs, and retained funds as distinct USDC values.

A direct sale uses the same pipeline with verified raw xStock units for spend
and scaled share quantities for display. A temporarily unfunded sale can use
a compatible sponsored order, and otherwise reports native funds required.
Projected sale proceeds never satisfy the upfront balance check.

## Proposed inactive successor

| Proposed `gecko-mainnet-draft-3` control | Limit |
| --- | --- |
| Scope | The enrolled Owner wallet and the verified AAPLx/USDC pair. This proposal permits compatible managed v0 and JupiterZ orders. |
| Buy spending | Up to 10 USDC cumulative across one purchase and its optional conversion. Up to 0.25 USDC of that budget can fund native costs. |
| Sale | One sale within actually acquired raw shares. Maximum quoted proceeds of 12 USDC and maximum 22 USDC across actual buy debits plus quoted sale proceeds at approval. Favorable variable execution can credit above the approved sale quote. Reconciliation still records the actual credit. |
| Native spending | At most 18,000 lamports in network costs and 1,559,560 in setup per order. The user-payable maximum is 1,577,560 lamports per leg and 3,155,120 cumulatively. The funding conversion requires complete native-cost sponsorship. These are proposal limits and runtime checks still establish the actual costs of each exact message. |
| Price protection | At most 100 bps execution slippage, 150 bps absolute price impact and 125 bps embedded trading rate. The message must enforce the protected minimum. |
| Cardinality and lifetime | One unresolved leg per wallet, up to three dispatched transactions, at most 30 seconds of evidence lifetime and a separately approved window of up to 30 minutes. |

This proposal has `approved: false`. The earlier policy retains its inactive
JupiterZ-only, zero-slippage and zero-user-cost restrictions. Changing a
capability or naming the proposed policy in the environment cannot activate it.
Migration `0005_general_canary_execution.sql` adds the managed single-signer
journal shape and unique continuation link. Runtime checks the migration when
the successor is approved. It is only applied to a disposable local database
in this block.

## Verification and handoff

Run `npm test`, `bash scripts/check-transaction-postgres.sh`, `npm run lint`,
`npm run typecheck`, `npm run build`, `node scripts/check-auth-http.mjs --skip-build`,
and `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs`. The browser
fixture runner exercises normal investment review, protected Preview planning
and the refreshed purchase after finalized funding. The PostgreSQL suite drives
both exact consent calls and synthetic sign-only packets, concurrent submissions,
restart with an ambiguous funding result, managed settlement with output different
from simulation, sale accounting, stale review and a declined continuation.
The planner fixtures exercise different markets, rejected funding credit and
unsupported packets. [Draft branch CI](https://github.com/franRappazzini/debro-app/actions/workflows/ci.yml?query=branch%3Ad3-3-investment-execution)

Local coverage passed with 368 unit tests and two PostgreSQL suites skipped in
the default run, 74 tests in the disposable PostgreSQL run, and 137 built-app
HTTP checks. Normal investment, protected Preview and post-funding continuation
browser fixtures passed. Lint, typecheck, production build and a staged
credential-pattern scan passed. The scoped audit passed under the temporary
Privy exception with 12 covered high findings and zero critical findings.
GitHub runs the exact draft head's documentation, lint, typecheck, unit,
production build, HTTP and audit checks for the protected base.
[Draft PR checks](https://github.com/franRappazzini/debro-app/pull/153/checks)

The Owner's historical 10, 5 and 1 USDC simulations from merged #151 returned
0.0288138, 0.01440596 and 0.00288082 scaled AAPLx, respectively. They used Metis
with Whirlpool for the first two amounts and Byreal for the third. They were
direct user-funded simulations with 100 bps automatic slippage and
independently verified rent of 1,559,560 lamports. They created no reservations.
D3.3 adds deterministic execution evidence. Live Jupiter signing, dispatch,
finalized metadata compatibility and a real zero-native funding sequence
remain unverified.

D3.4 can use `POST /api/trading/canary-review` for an initial financial review
and `POST /api/trading/canary-operation` with `current` or `status` to restore
progress. Use `continue` with the finalized funding ID to review the fresh
purchase and `decline` with that ID to finish with partial completion. Each
confirmed review retains its own `approve`, `sign` and `submit` sequence.
Use the distinct leg stages and USDC cost fields to present
the funding decision, post-funding review and partial completion. Preserve the
original and refreshed amounts and the separate consent barrier. Review the
expired and ambiguous journeys with the fixture browser before final ticket
sign-off.

For later controlled activation, the Owner must review the successor scope,
exact integrated SHA, isolated database migration, protected Preview and
evidence escalation procedures. The separately authorized canary should first
check real sign-only compatibility and finalized RPC encodings for the
approved direct packets. Subsequent approval and exposure are needed for the
two-leg zero-native test and a direct sale. Retain wallet history and verify
every finalized debit, credit, fee and setup cost against the two approved
messages before expanding access. No live signing, submission, wallet funding,
deployment, merge or service configuration was performed in this block.
