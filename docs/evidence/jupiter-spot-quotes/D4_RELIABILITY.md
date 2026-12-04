# D4 Jupiter reliability and investment responsiveness

The remote `gecko-mainnet` branch and merged PR #155 both pointed to
`78ddc4eec082bdad792470b5ed38b56b921c6fc6` at the start of D4. The target is an
Owner-only read-only Preview. The financial policy, capabilities, authorization,
reservation, signing and settlement rules remain inactive and unchanged.

## Request lifecycle and cause

D3.4 used a five-second, single-attempt Jupiter GET. A 429 stopped further
planning reads. Route comparisons and a larger sponsored suggestion could spend
requests before essential funding and native-cost valuation. Normal tickets and
Owner diagnostics used separate HTTP actions and shared the upstream main bucket,
with no shared admission, in-flight coalescing, or provider feedback. The
per-user HTTP abuse guard counted requests per server instance and did not model
Jupiter's organization quota.

| Consumer | D3.4 Jupiter requests from code and fixtures | D4 |
| --- | --- | --- |
| Taker-free indicative quote | One GET per HTTP read. Edit and open-review could ask twice for the same exact input. | Share concurrent equivalent reads and cache validated indicative terms for up to two seconds. |
| Normal ticket | One unrestricted wallet-bound GET, followed by bounded requote, fallback, and optional calls. A fully sponsored direct route in the fixture took one GET, or two after an incompatible initial router. Opening a still-fresh read-only review uses the displayed plan. | Six GET attempts per planning invocation, including retries. One bounded browser replay permits up to twelve across a recovery cycle. |
| Protected diagnostics | Owner-triggered plan uses the same planner. Legacy JupiterZ-only order inspection makes one GET. Diagnostics can overlap a ticket and duplicate provider work. | Same shared bucket, lower-priority admission, and reusable in-flight read-only orders scoped to the enrolled wallet and exact query. |
| Exact review and post-funding purchase | A fresh planner invocation per exact review. The continuation independently refreshes balances and purchase terms after reconciliation. | Fresh wallet-bound orders, a twelve-attempt server ceiling, and no sharing of executable review packets. User or parent authorization still binds the exact terms. |
| Same-amount sponsorship comparison | One additional order after a simulated route with user-paid native consumption. A market quote may be needed to compare the net saving. | Attempt only after the primary route and needed valuation, with spare budget and lifetime. Exclude previously rejected routers. |
| Larger sponsored amount | Up to one additional wallet-bound order, including before funding or in some unsuccessful protected plans. | Probe only after establishing a usable primary and essential evidence. Keep the existing amount and wallet limits. Show only fresh, independently verified complete sponsorship. |
| Native cost valuation and funding sizing | Native valuation reuses an exact amount inside a plan only. Each valuation or sizing lookup could make up to two GETs. | Share equivalent in-flight lookups. Validated preview SOL/USDC valuation evidence is reusable for two seconds, scoped to the exact amount and validation policy. Funding sizing is fresh. |
| Funding conversion | One or more wallet-bound order candidates, plus funding sizing, a purchase plan for the remainder, and exact-review funding valuation if needed. This could approach the twelve-GET ceiling. | Complete prerequisite conversion and purchase planning before optional work. Exact post-funding review still uses settled debit, fresh balance and parent bounds. |

The Owner's protected D3.4 sample had three usable observations out of four
recorded planning attempts. The failed 10 USDC attempt had at least two upstream
requests, evidenced by Dflow's `managed-exact-input-unestablished` result followed
by a Jupiter 429. The three usable observations each establish at least one
order, and their complete upstream counts and latencies were not captured.

| Owner observation | Result |
| --- | --- |
| 10 USDC | JupiterZ, partially sponsored and simulated, zero slippage, about 0.107335 USDC in account setup |
| 10 USDC | Dflow incompatible, followed by a rate-limited request. No transaction was submitted. |
| 5 USDC | Simulated Metis split, Meteora DLMM 8.85% and Whirlpool 91.15%, 100 bps slippage |
| 1 USDC | Simulated Metis split, Meteora DLMM 38.2% and Whirlpool 61.8%, 100 bps slippage |

The Owner's separate normal ticket test eventually displayed all three AAPLx
reviews. Estimated and minimum shares were 0.02885429 / 0.02856575 at 10 USDC,
0.01442744 / 0.01428317 at 5 USDC, and 0.00288558 / 0.00285672 at 1 USDC. Each
showed about 0.11 USDC in additional costs. The 1 USDC request initially showed
unavailable. The error code was not captured, so its classification and the
sample's first-attempt rate are unknown. The traces do not establish the
subscription tier, exact quota utilization, or whether the recorded 429 came from
the organization quota or a separate firewall limit.

## Coordination and recovery

Jupiter uses a 60-second sliding organization window for the main bucket.
`x-ratelimit-reset` is an absolute Unix-seconds timestamp for the next free
slot. `x-ratelimit-remaining` can be negative. D4 validates both count headers,
uses the reported current count as a conservative fallback for missing
remaining, and honors applicable `Retry-After` on 429 and 503. The coordinator
backs off with a bounded fallback when headers are absent, avoids admission when
headroom is exhausted, and uses a maximum of two in-flight calls and paced
admissions. `/execute` stays on its separate bucket and single-dispatch path.
[Jupiter rate limits](https://developers.jup.ag/docs/portal/rate-limits)

Migration 0007 adds a single quota row per environment/main-bucket scope to the
existing PostgreSQL schema. A locked row and the database clock govern admission,
short concurrency leases, and provider feedback across Preview instances.
The row holds no API key, user identity, wallet, transaction, or provider request
ID. The default allowance is 30 application GETs per minute. An existing
deployment can set `DEBRO_CANARY_JUPITER_REQUESTS_PER_MINUTE` to its verified
organization allocation. This default is an application ceiling independent of
the account's tier. Quota feedback is also needed when other clients use the
organization or Jupiter applies a firewall rule. The protected Preview is the
distributed scope here. Standalone tools and non-Preview indicative paths retain
a local guard and need their own shared allocation if hosted across multiple
instances.

A GET can make two attempts. Short retries use jitter and have a five-second GET
deadline. An invocation can spend up to fourteen seconds planning after loading
wallet balance evidence. A reset outside the server wait budget yields a
relative retry deadline for the normal ticket. The browser can replay once
within a 75-second cycle, including short provider resets and unavailable routes.
Changing direction, amount, or wallet cancels superseded work. One automatic
expiry refresh is allowed per editor input while visible. Prepared financial
reviews and ambiguous submissions continue through existing explicit approval
and durable reconciliation. Neither participates in generic browser replay.

Initial route discovery stays unrestricted. On unsupported profiles and
transactionless responses, alternatives use attempt-local router exclusions
where applicable. Missing routes and expired packets can trigger fresh discovery.
The planner will not re-inspect the same packet under the same router and exact
request. Automatic slippage remains the default. The existing bounded tightening
requery applies when automatic slippage is outside policy. The order contract
describes ExactIn and the quoted `inAmount`, but provides no new enforceable
Dflow instruction evidence that establishes the signed packet's exact input.
Dflow's unestablished shape remains inadmissible. The existing Metis split-route
and JupiterZ validators still apply to each packet.
[Jupiter Get Order](https://developers.jup.ag/docs/api-reference/swap/order)

Required planning and cost evidence take precedence over same-amount comparisons,
suggestions and protected diagnostics. Low-priority admission reserves six local
slots for required requests and avoids competing with an active GET. An optional
lookup only runs with fresh headroom and cannot turn a verified direct plan into
a throttled one. A missed optional lookup can legitimately leave the ticket
without a suggestion. The accepted plan retains one aggregated additional-cost
row and the collapsed cost details disclosure. The disclosure describes
when an account setup deposit is normally one-time.

## Fixture measurements

The planner matrix used 12 independent normal ticket runs with deterministic
Jupiter and RPC responses. At each amount, one control succeeded on the first
route and three runs recovered from no route, quote-only, or expired order.
This measures D4 recovery within the fixture rather than a deployed success rate.
The fixture planner uses injected order readers, so the latency excludes real
network, database and pacing costs.

| Input | First route usable | Usable after recovery | Fixture Jupiter GETs | Planner latency |
| --- | ---: | ---: | --- | --- |
| 1 USDC | 1/4 | 4/4 | 1 for control, 2 for each recovery | 8–19 ms |
| 5 USDC | 1/4 | 4/4 | 1 for control, 2 for each recovery | 8–21 ms |
| 10 USDC | 1/4 | 4/4 | 1 for control, 2 for each recovery | 7–19 ms |

The three regular browser ticket recovery runs each used two HTTP plan requests,
kept the requested amount, and required zero manual retries. The first response
in each series was an injected transient failure and the second was a valid
review. Observed elapsed times to the review were approximately 3.5 seconds each
in Orca, including input debounce, fixture retry delay and browser automation.
Changing the amount during a wait prevented the stale retry. Exhaustion issued
two requests and presented one safe manual refresh. These browser requests were
mocked at the application HTTP boundary and dispatched zero Jupiter traffic.

In the transport fixture a 429 with an absolute reset two seconds ahead sent the
second GET at the reset. A 30-second reset returned a typed delay after one GET.
Thirteen permitted equivalent indicative reads in the HTTP handler fixture used
one provider response within the cache window. Independent database connections
shared the same quota row, and the synthetic funding and subsequent purchase
completed within ten fixture GET slots. The funding test retains exact debit,
parent approval, one claimed dispatch per leg, and finalized reconciliation.

## Checks and activation readiness

- Unit suite includes reset parsing, malformed or missing headers, retry
  exhaustion, deduplication and cancellation, normal transient routes at 1, 5 and
  10 USDC, Dflow-to-JupiterZ fallback, optional throttling, expired packets, both
  liquidity markets in Metis split routes, and exact authorization.
- Disposable PostgreSQL suite verifies cross-connection quota admission,
  reservations, bounded continuation, ambiguous submissions and settlement.
- Offline application HTTP checks, Orca normal-ticket and continuation browser
  checks, lint, typecheck, production build and scoped dependency audit were run
  against the draft. The scoped audit accepted the existing 12 high findings
  under the approved Privy Zod exception.
- The only live observations above are the Owner's D3.4 observations. No isolated
  authorized Mainnet planning session was available for a D4 sample, so a D4
  live success rate, upstream counts, latencies and response headers are
  unmeasured. No live signing, execution, deployment, or remote migration was
  performed.
- Financial activation remains pending. The existing isolated database requires
  migration 0007 before the Preview can coordinate live GETs. The actual provider
  allocation and D4 read-only measurements still require Owner verification.
