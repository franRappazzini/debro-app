# Issue #233 — CRWDx Jupiter no-route investigation

Read-only Mainnet evidence collected on 2026-12-09 against Jupiter Swap API V2
(`GET https://api.jup.ag/swap/v2/order`). No transaction was signed, submitted or
funded. Pair: USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) → CRWDx
(`Xs7xXqkcK7K8urEqGg52SECi79dRp2cEKKuYjUePYDw`, 8 decimals, Token-2022 with a
Scaled UI Amount multiplier of 4). AAPLx was used as a known-working comparison.

## Observed provider behavior

- CRWDx is routed by Jupiter, typically through JupiterZ (RFQ). A successful
  order returned `router: "jupiterz"`, `feeMint` USDC, `gasless: true`, a v0
  transaction, an `expireAt` Unix-seconds string and a single route step
  labelled `JupiterZ`.
- The same wallet-specific request intermittently returned HTTP 400
  `{"error":"Failed to get quotes"}` and the identical request returned a
  valid JupiterZ order seconds later. In a 10-request comparison window CRWDx
  failed 2 times while AAPLx failed 0 times. At 1 USDC the wallet-specific
  request failed repeatedly; at 10 USDC it mostly succeeded.
- Excluding JupiterZ (`excludeRouters=jupiterz`) returned the same
  `Failed to get quotes` for CRWDx, while excluding any other single router
  still returned JupiterZ. So the CRWDx route in this window exists only
  through JupiterZ, and the failure is the provider failing to produce a quote,
  not DeBro excluding a router.
- DeBro's initial discovery request carries no router exclusion,
  `excludeDexes`, payer, receiver or referral parameter. Only
  `swapMode=ExactIn` and `maxSupportedTransactionVersion=0` are added.

## Root cause found

`{"error":"Failed to get quotes"}` (and `no quote available`) was classified as
`jupiter_no_route`, including in the existing D4-R.4 evidence note. That string
is an aggregation failure: all routers may have failed to answer for one
request, and the same request can succeed moments later. It is not proof that
the pair has no route. The planner also stopped after a single such attempt and
reported `no-supported-route`, and once a router was excluded after a
route-specific rejection, an absent fallback response finalized the plan as if
the provider had no route at all.

A second, independent local restriction was found in the JupiterZ RFQ profile:
when the taker's output token account already exists, Jupiter still includes an
idempotent create-ata instruction and reports a conservative rent estimate. The
previous profile rejected that packet (`profile-rent-sponsor`, `profile-ata-layout`)
before the unsigned simulation that actually proves whether rent is charged.

## Changes

- `jupiterQuoteUnavailable` now separates a transient provider quote failure
  from a definitive `jupiterNoRoute`; the new `jupiter_quote_unavailable`
  diagnostic maps to `provider-failure` and never to `no-provider-route`.
- Provider-first discovery retries a router-free no-quote response (bounded by
  the existing request budget and deadline) and re-offers the full router set
  once when a fallback's own exclusions produced the absence.
- The JupiterZ RFQ simulation profile accepts a sponsored idempotent create-ata
  with a conservative rent estimate when the output account already exists.
  The simulation still reconciles actual lamports, token deltas, CPI and exact
  maker/taker balances; equality of the reported rent is only required when an
  output account is actually created. A taker-funded idempotent creation stays
  rejected: if the account disappeared before execution, the same instruction
  could recreate it and charge rent the review never authorized.
- No router allowlist, exclusion list, amount limit or slippage change was
  introduced. Metis, JupiterZ, Dflow and OKX remain eligible at initial
  discovery for Buy and Sell.

## Verification

- `npm test`: 605 tests, 588 passed, 17 skipped, 0 failed.
- `npm run typecheck` and `npm run lint` pass.
- New/updated regressions in `tests/jupiter-order-inspection.test.mts`:
  transient quote failure retried and recovered; exhausted quote failure stays
  `provider-temporary` instead of no-route; re-offer after an excluded router's
  fallback has no route; a transient unrestricted re-offer is not reported as a
  definitive no-route; all routers eligible at discovery in both directions;
  sponsored idempotent create-ata with conservative rent verifies through
  simulation while a taker-funded one stays rejected; CRWDx-style scaled mint
  keeps its exact quantity scale.
- `tests/mainnet-sell-routing.test.mts` distinguishes
  `Failed to get quotes` (transient) from `No routes found` (definitive).

## Remaining limitations

- A live Review needs the Owner's funded wallet and user consent; no live
  signing or broadcast was performed.
- CRWDx JupiterZ availability remains intermittent and upstream-controlled.
  In one observed unsigned packet the market maker's output token account held
  fewer atoms than the quoted output and the simulation failed at the RFQ fill
  instruction. That packet was not executable at observation time; the exact
  upstream cause was not established, and it is not a DeBro routing exclusion.
- The material authorization-profile change requires independent review of the
  exact final head before integration.
