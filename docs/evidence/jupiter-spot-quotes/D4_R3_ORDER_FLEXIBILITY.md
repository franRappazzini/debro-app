# D4-R.3 order routing, slippage settings and managed sale review

Offline evidence for the Owner-approved Buy/Sell order settings and Jupiter
routing parity work. No Mainnet signing, submission, live quote or deployment
was used.

## Behavior

- Order discovery starts unrestricted across Metis, JupiterZ, DFlow and OKX.
  Every packet still passes independent inspection and simulation before it
  can be selected. A router rejected for a slippage violation is only excluded
  from the next bounded attempt; the retry keeps the exact same Custom value or
  continues to omit the parameter for Auto.
- Automatic slippage is the default. The order request omits `slippageBps`.
- An explicit custom tolerance is an exact integer from 10 to 500 bps
  (0.1%–5%) and is sent unchanged. The provider's returned slippage may not
  exceed it. A violation is reported as `policy_slippage` and is never retried
  with a wider value.
- A JupiterZ-only request still sends the exact selected Custom bps with the
  same router exclusions; only Auto omits the parameter. A fixed-output RFQ
  packet's zero effective output tolerance is validated separately from the
  requested value, and the review shows the selected mode with Jupiter's
  effective value separately when it differs.
- The requested setting (Auto or the exact Custom bps) is persisted in the
  immutable canary review payload and in the approved intent terms. Review
  replay with the same idempotency key rejects a different setting, including
  after a concurrent save. Reservation, approval, signing and submission all
  revalidate with the persisted ceiling, so an approved Custom value above the
  automatic 100 bps ceiling can still reach reservation while historical
  Auto-only reviews keep their original behavior.
- The D4-A amendment is versioned separately from the campaign key:
  `gecko-mainnet-d4a-v1` remains the ledger scope and
  `gecko-mainnet-d4a-authorization-v2` records the policy-scoped 10–500 bps
  Custom range. The revision is part of the immutable review payload and the
  approval terms, and the persisted value is range-checked again at durable
  recheck. Historical reviews without a revision remain recoverable. Owner-run
  activation is documented in the Mainnet runbook; no scope, key or migration
  changes.
- Temporary canary limits are separated from general planning. General planning
  still verifies transaction shape, simulation, exact input and the on-chain
  minimum, and still exposes economics and true wallet solvency, but it no
  longer excludes a route merely because the temporary canary price-impact,
  trading-fee, sponsored-network or rent thresholds are exceeded. Executable
  canary reviews keep those limits and report exact observed and allowed
  values. Paired fixtures prove the same observation is usable for general
  economics and rejected as canary valuation evidence.
- The Buy/Sell ticket has a collapsed `Order settings` disclosure directly
  above the primary action. Expanded it offers Auto/Custom, Auto guidance,
  0.5%/1%/2% presets, a 0.1%–5% entry in 0.01% steps, and the higher-slippage
  warning above 1%. A change invalidates the current quote and requotes the
  same input and direction. Invalid typed text disables submission instead of
  leaving a stale tolerance applied, and the error appears after blur rather
  than on every keystroke.
- Review displays the exact input, estimated and minimum output, the chosen
  slippage tolerance (with Jupiter's effective value when it differs), signed
  price impact, trading-fee rate and additional network cost. The same row
  order is used in the plan and non-plan layouts. A zero impact renders `0%`
  rather than `-0%`, and a historical review without the favorable flag
  recovers its sign from the stored signed Jupiter impact. The slippage entry
  hint is associated with the input for assistive technology, and the >1%
  warning uses a distinct semantic warning style at 13px instead of looking
  identical to the hint.
- Managed ExactIn sales are no longer rejected before inspection as a
  `simulation_profile`. The general planning path supports them with an exact
  input debit and the independently verified on-chain minimum.
- A temporary canary policy may still require a fixed sale output. Managed
  ExactIn establishes a floor, not a hard maximum, so a sale without the
  managed-sale consent is rejected with `policy_sale_output_unverified` and
  `{actual, limit}` metadata. The most specific canary diagnostic is preserved
  even when a later fallback attempt fails for a generic transport reason, but
  a rate-limit outcome reports its own code and never inherits an earlier cap's
  values.
- Protected Preview and failed executable review responses keep sanitized
  attempts, and expose a precise failure class
  (`no-provider-route`, `unsupported-format`, `simulation-failure`,
  `insufficient-network-funds`, `slippage-restriction`, `canary-restriction`,
  `rate-limit`, `timeout`, `provider-failure`, `insufficient-balance`,
  `stale-evidence`) alongside the legacy reason. Insufficient lamports from a
  simulation error map to `insufficient-network-funds`.

## Applied D4-A managed-sale policy

The Owner approved a separate managed-sale consent,
`gecko-mainnet-d4a-managed-sale-v1`, while the campaign ledger keeps
`gecko-mainnet-d4a-v1`. For an independently verified variable-output managed
D4-A sale, the hard 2 USDC finalized cap is replaced by a **2,000,000-atom
quoted-output cap**: both the quoted and independently simulated output must be
at most 2,000,000 atoms before approval, including the exact boundary, and the
approval binds the ExactIn instruction's own minimum-output floor rather than a
possibly looser provider threshold. Exact AAPLx debit and the USDC credit floor
are still independently checked.

The cap is an approval bound, not a settlement maximum. Managed ExactIn only
encodes a floor, so finalized proceeds can legitimately be favorable and exceed
2,000,000 atoms. Finalized reconciliation accepts output at or below the cap and
favorable output above it when the exact input debit and the on-chain minimum
are independently verified; invalid debit or below-minimum credit is still
rejected. A favorable fill is a success, never an incident. The historical
fixed-output RFQ settlement checks and commitments are unchanged.

The managed-sale consent and the v2 Custom authorization are carried in the
immutable review payload and approval terms and revalidated at reservation,
signing, submission and recovery. D4-A Custom requires v2 provenance at every
durable boundary; an unversioned historical Auto review stays recoverable and is
never classified as Custom. A missing revision cannot authorize a new managed
sale.

## Checks actually run

Final verification used Node v26.13.1.

| Check | Result |
| --- | --- |
| `node --test` | 428 tests, 426 passed, 2 skipped (PostgreSQL-dependent), 0 failed. |
| `bash scripts/check-transaction-postgres.sh` | 101 passed, 0 skipped, including the historical campaign, a Custom 500 bps review through reservation, signing and submission, durable revalidation of the D4-A authorization revision, and a legacy Auto 286,420-atom purchase replayed through v2 managed sales below, at and above the cap with recovery. |
| `npx tsc --noEmit` | Passed. |
| `npm run lint` | Passed. |
| `npm run build` | Passed. |
| Signing browser lifecycle on `localhost:3000` | Passed: fresh Buy, recovered Sell and fresh Sell settlements, completion modals, portfolio refresh, expired dismissal, and Buy-side settings with a failed discovery. |

The offline browser fixture server is `scripts/serve-discover-fixture.mjs`.
It now accepts `--port`, and the browser harness accepts `--origin` and
`--d4-r3`, so both fixture lifecycles can use `http://localhost:3000` and a
dedicated D4-R.3 evidence directory without changing environment variables.

## Screenshots

Fresh D4-R.3 captures from the isolated signing fixture build on
`http://localhost:3000` are committed under `d4-r3/`. The full lifecycle run
passes fresh Buy through review, confirmation, simulated settlement, completion
and portfolio refresh, then a recovered Sell through its settlement modal,
acknowledgement, inventory and event-driven refresh, historical suppression,
expired-order dismissal, and Buy-side Order settings including failed
discovery. A separate `--sell-fresh-lifecycle` run exercises a fresh Sell from
review through confirmation, validated signed bytes, dispatch, simulated
finality, Sale complete and portfolio refresh using the exact reviewed values.

| File | Surface |
| --- | --- |
| `ticket-{desktop,mobile}.png` | Fresh Buy ticket |
| `processing-{desktop,mobile}.png` | Submitted order |
| `checking-{desktop,mobile}.png` | Recovered pending order |
| `success-{desktop,mobile}.png` | Investment complete |
| `sale-success-{desktop,mobile}.png` | Recovered Sale complete |
| `fresh-sell-review-{desktop,mobile}.png` | Fresh Sell review with exact input and effective slippage |
| `fresh-sell-processing-{desktop,mobile}.png` | Fresh Sell submitted |
| `fresh-sell-success-{desktop,mobile}.png` | Fresh Sale complete |
| `fresh-sell-portfolio-{desktop,mobile}.png` | Refreshed portfolio after the fresh sale |
| `portfolio-{desktop,mobile}.png` | Refreshed portfolio |
| `expired-{desktop,mobile}.png` | Expired unsubmitted order |
| `order-settings-{desktop,mobile}.png` | Expanded Custom 2% with the warning |

## Correction round 2 (final authorized correction)

- Approval now re-checks the independently refreshed pre-approval simulation
  against the 2,000,000-atom managed-sale cap before reserving, even when the
  frozen review and its normalized commitment were within the cap. Finalized
  settlement remains uncapped and favorable proceeds above the cap are a
  success once the exact debit and authorized minimum are verified.
- Persisted executable review payloads are canonically digest-bound (jsonb
  does not preserve key order), and the durable approval terms, message,
  effect commitment, policy commitment and consent revisions are revalidated
  at signing, dispatch and recovery. Historical unversioned rows keep their
  original shape and are bound through the approval fields instead.
- An over-cap managed attempt keeps its primary cap diagnostic while the
  bounded fixed-output RFQ fallback remains eligible. Unsafe u64 observed
  values are emitted as exact decimal strings.
- The historical fixture now rewrites the persisted purchase into the original
  writer's shape and recomputes its payload hash, using the verified
  1,000,000-USDC-atom purchase, 286,420 AAPLx credit and 1,564,719-lamport
  user cost. It covers held reservations, cost and turnover continuity, no
  second purchase, oversale, below/at/above settlement, replay and recovery.
- D4-A negative settlement regressions cover a below-minimum credit and an
  invalid finalized debit without releasing the reservation, plus an
  above-cap refreshed approval simulation.
- The fresh Sell browser fixture now starts from the AAPLx position, removes
  the exact reviewed debit and credits actual USDC proceeds, with a minimum
  below the quote and review/settlement network costs that agree.

## Remaining limitations

- Live Jupiter route verification is still a residual blocker. The default
  unrestricted router set is exercised with offline fixtures only.
- Managed ExactIn still provides no instruction-level hard maximum at
  settlement. The approved policy bounds quoted and simulated output before
  approval and reconciles favorable finalized proceeds as a success; it is not
  a settlement ceiling.
- The legacy read-only canary review path has no execution terms to bind a
  Custom tolerance to, so it rejects Custom explicitly instead of silently
  downgrading it to Auto.
