# C2 — Offline investment transaction lifecycle

C2 extends the existing PostgreSQL journal, v0 wire checks, fixture Jupiter
adapter, economic validation, wallet signature checks and reconciliation.
The application still serves the authenticated indicative quote endpoint and
renders a disabled confirmation button. All C2 order, signature, dispatch and
settlement evidence comes from isolated fixtures.

## Review and approval

The server-side fixture adapter normalizes taker-specific ExactIn orders. JupiterZ
Unix-seconds strings and strict ISO timestamps share one expiry parser. Signature,
priority and rent amounts and payers remain distinct. A missing amount stays
unknown. The fixture validator checks verified wallet association, native USDC
and exact xStock identity, account and mint state, a fresh blockhash with
independent height evidence, and the unchanged v0 message. It checks both
leg transfers, exact net debit and credit, minimum output, and every SOL delta.
Buy and Sell use raw atoms. Sell Max uses the verified raw available balance,
including where conversion from displayed units would lose an atom.

The review binds one journal ID to the identity, asset, direction, raw amounts,
minimum output, rational effective price, native USDC denomination, provider
request, message digest, ordered signers, reviewed effects, payer assignment and
policy version and bounds. Quote, provider order, blockhash, mint, balance,
simulation and approval deadlines each apply. Valuation freshness and the UTC
accounting boundary can shorten usability. A changed message, mint scale, cost,
amount, security finding or approved policy requires a new review.

Confirmation revalidates the reviewed order and inserts the durable approval,
exact input hold and financial exposure together. Migration 0002 adds approval,
submitted signer slots and spend-account fields to the existing table. User and
spend-account advisory locks enforce daily limits across wallets and raw input
limits across confirmations, including across user identities associated with
the same wallet. Fresh balances must cover other holds and effects finalized
since balance observation. The existing unique provider ID, message commitment
and user idempotency constraints remain in force. These records coordinate
offline accounting only.

## Sponsor costs and scopes

The sponsored fixture checks maker payment of signature and priority fees, the
separate rent payer, account allocation and initialization, Token-2022 transfer
checks, and zero taker SOL change. Verified net transfers show whether a separate
user debit occurred. An indicative trading rate with unknown fee atoms is kept
as a rate, and no trade-price component is charged a second time. Independent
valuation, amount, daily exposure, slippage, price impact, trading-rate, network
fee and rent checks still apply. The fixture rejects unexpected native debits,
user-funded rent and unknown required fee amounts. The rent check allows the
observed 71,120-lamport difference only when the reviewed Token-2022 ATA trace
and actual sponsor debit match the separately verified allocation and rent.

| Profile | Evidence |
| --- | --- |
| Synthetic three-signer sponsored buy, with an existing or new xStock ATA, partial balance spend, zero SOL or unchanged positive SOL | **OFFLINE VERIFIED** |
| Synthetic sponsored partial Sell or raw Sell Max to an existing or new native USDC ATA | **OFFLINE VERIFIED** |
| Prior synthetic single-signer fixtures and full finalized-window absence checks | **OFFLINE VERIFIED** |
| AAPLx and SPYx JupiterZ buys with 10 native USDC and zero SOL, including the 179-byte Token-2022 ATA | **SIMULATION VERIFIED** in B3 |
| Metis automatic fee payer and referenced lookup table resolution | **LIVE VERIFIED** for the sampled read-only evidence. Runtime CPI and settlement are **BLOCKED** |
| Live Privy signing compatibility, JupiterZ co-signing and managed execution, funded sells and other funded profiles | **NOT OBSERVED** |
| Dflow and OKX execution, unknown CPI, active transfer hooks, frozen or paused transfers, or taker-paid SOL | **UNSUPPORTED** |

The synthetic program and reviewed fixture trace are required for fixture
preparation and submission. B2 inspection and B3 unsigned simulation continue to
produce diagnostic evidence with execution eligibility false.

## State transitions

```text
Review prepared
  → confirmed (approval + input hold committed)
  → signing (taker slot can be non-zero)
  → pending (submission claim committed before dispatch)
  → finalized / failed (independent finalized packet and account effects)
  → expired (unclaimed, or a legacy claim with independent proof of absence)
```

The taker signs the unchanged message. Signing preserves every other signature
slot. The journal records the exact submitted slots, including any valid
provider signatures already present. The attempt ID and provider request ID
remain usable while slot zero and the final transaction signature are unknown.
A provider-returned signature is a correlation hint. Final reconciliation
checks the finalized packet against independently supplied network and outcome
evidence, verifies every signature against the exact message, and preserves the
submitted taker and any pre-existing provider signatures. The fee payer's
signature becomes the final transaction ID only with verified evidence if it
was missing at submission. See [Solana transaction structure](https://solana.com/docs/core/transactions/transaction-structure).

A restart after claiming performs reconciliation only. Provider success,
rejection, rate limits, malformed responses, lost responses and timeouts keep
the input hold pending. Finalized success settles the exact reviewed token and
SOL effects. Finalized failure must exhibit only the reviewed fee-payer charge
and no token movement. It stops holding input while preserving the journal's
daily-exposure accounting. Unclaimed approvals expire safely. The legacy
absence proof is signature-based, so a managed claim without an independent
finalized transaction remains unresolved even after the order and blockhash
expire. A missing lookup or provider rejection cannot establish absence.

## Review screenshots

The existing ticket distinguishes indicative trading costs, unconfirmed
additional fees and the amount already quoted. The total awaits fee
confirmation. Sell shows the actual effective quantity beside the typed
request when they differ. A failed refresh suppresses price validity, and
an expired session clears the review. A separate presentation contract can
render server-validated terms when an authorized integration exists. The
captures use a synthetic session and fixture quote and market data. The
research chart is the existing public TradingView widget.

- [Buy review](c2/buy-review.png)
- [Sell review](c2/sell-review.png)

Use the existing synthetic application server and
`node scripts/check-investment-browser.mjs <orcaPageId>` for the visual checks.
`bash scripts/check-transaction-postgres.sh` runs both journal migrations and
the concurrency and reconciliation cases on a disposable Unix-socket cluster.

## Remaining activation gates

C3 requires explicit authorization. Its scope should include server-verified
Mainnet wallet association and fresh mint, balance and blockhash evidence,
server-owned review handoff, Privy v0 signing compatibility, actual Jupiter
request and co-sign behavior, independently maintained route and CPI profiles,
trusted live valuation, and durable reconciliation with an incident procedure
for unknown signatures. Funded sells and managed execution require separately
approved live evidence. Metis runtime review remains its own gate. Mainnet
wallet, database and deployment isolation and TradingView bootstrap isolation
remain prerequisites.

The existing USD 1,000 per-operation and USD 5,000 daily exposure limits remain
the application baseline. Before a canary the Owner must approve its tighter
exposure budget, executable price-impact and slippage limits, trading and
network/rent fee ceilings, treatment of unverifiable charges and tolerated
unexpected debit. C2's deterministic sponsored profile requires zero unexpected
debit and uses fixture-only policy thresholds.
