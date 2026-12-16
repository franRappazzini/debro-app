# Jupiter web migration fixture and request budget

[#315](https://github.com/franRappazzini/debro-app/issues/315) measures the candidate with deterministic provider responses, fake time and disposable PostgreSQL. CoinGecko remains the default. Browser requests count reads to the authenticated market route. Upstream requests count fixture dispatches after quota admission. Neither measures a live provider's latency, field coverage, entitlement or effective quota.

## Reproduce

Run the browser fixture on Node 26 with Playwright installed outside the repository, and run the quota/refresh suite from the repository root. [Market fixture setup](../jupiter-web-market-consumers.md)

```sh
node scripts/check-jupiter-market-browser.mjs /absolute/path/to/playwright/index.mjs
node scripts/check-jupiter-market-browser.mjs /absolute/path/to/playwright/index.mjs --portfolio-trade
node --test tests/web-market-migration-budget.test.mts
bash scripts/check-transaction-postgres.sh tests/web-market-migration-budget.test.mts
```

The PostgreSQL runner creates a fresh unprivileged local cluster and removes it on exit. Its two connections exercise the existing quota table, store and coordinator. The browser starts from a temporary build with synthetic credentials and intercepted upstream transport. No logged identifiers, real wallets, external authentication or market credentials are required.

## Request measurements

| Case | Browser market API requests | Fixture upstream requests |
| --- | ---: | --- |
| Cold Home → Discover → asset detail → back, 1440 px | 1 | 3 Price (50, 50, 10), 2 Tokens (100, 8) |
| New browser sessions at 390 and 320 px on the warm instance, same navigation | 1 each | 0 |
| Direct asset detail with cold browser and warm server, then first minute | 1 target, 1 full refresh | 0 |
| Full cold catalog and next 15 scheduled foreground minutes | Refresh scheduler fixture | 48 Price and 8 Tokens including cold |
| Hidden document and window with no active market consumer | Refresh scheduler fixture | 0 |
| Two cold observation caches with one shared quota scope, sufficient fixture budget | Adapter fixture | 6 Price, 4 Tokens total, then 0 added for warm reads |
| Capacity five, two separate PostgreSQL connections and six optional Price batches | Adapter fixture | 4 optional dispatches, 1 interactive slot remains |
| Cross-instance cooldown after fixture 429 | Adapter fixture | 1 initial dispatch, 0 from a subsequent peer during cooldown |

The foreground run covers minutes 0–15 inclusive. Cold construction costs five requests. Fifteen one-minute refreshes add 45 Price calls and six Tokens calls. The steady fixture average is 3.4 requests per minute per fully active instance with complete observations. The single-flight cache shares full, targeted and overlapping reads inside one instance only. Shared persistence limits admissions across independent instances and preserves the trading reserve. It cannot coalesce observations between instances. A 429 during one already-dispatched batch does not retract earlier admissions.

The earlier CoinGecko [audit](../jupiter-market-data-migration.md) modeled nine upstream requests per cold full pass at 108 mints. The [cache](../market-observation-cache.md) and [adapter](../jupiter-market-data-adapters.md) evidence measured five cold Jupiter requests at 110 mints. This audit includes the two exact SOL/USDC references in Price V3 and enriches only the 108 catalog mints. It reproduces that cold request count through browser navigation and separately measures cadence and coordination. Provider omissions, failures, retries and independent cold instances can change counts.

The market browser verifies search, category filtering and width, a missing quote and legitimate zero change, the shared cooldown, stale and expired observations, and the unmarked shared CoinGecko API including historical percentage fields. Source switching does not infer a compatible execution unit or underlying issuer statistic from an exact token price. [Consumer evidence](../jupiter-web-market-consumers.md)

## Wallet and trade browser cases

The combined fixture builds the real user interface with the prepared market, RPC portfolio and reference-cost readers. A server-side mock supplies two associated wallets, verified RPC quantities and independent synthetic price basis. The app keeps an unpriced position visible and withholds the incomplete total and allocation. Switching wallets uses the selected server-verified wallet, adds zero browser market requests and dispatches zero additional upstream market reads. The fixture uses independent private admission state per viewport and reuses the same public market cache.

At 1440, 390 and 320 px the fixture verified one review for exactly 1,000,000 USDC atoms, with a displayed floor of 0.45 AAPLx and disabled confirmation. A simulated finalized operation produced exactly one scoped refresh at slot floor 121 and one reference HTTP read. The already warm Price cache added zero provider requests. The completion showed 0.001 SOL with clearly indicative 0.15 USD and 0.20 USDC at the fixture's depegged USDC price. The operation made zero signing or submission requests. After logout, an authenticated-only portfolio request returned 401.

The browser asserted zero CoinGecko dispatch during candidate wallet and trade cases. It inspected successful same-origin browser JS, HTML, streamed RSC and private JSON responses for a synthetic server-only credential sentinel. The integrated fixture found no sentinels across 60 successful responses at 1440 px and 62 each at 390 and 320 px. Tests use the repository's settlement and consent regression suite for authorized amount, packet and finalized-effect invariants.

## Before cutover

- Verify actual Preview endpoint, branch, database, user and grants with the Owner-run diagnostic. Confirm Devnet application resources and no release/canary contamination. Use the quota-only SQL and rollback from the [persistence runbook](../development-market-persistence.md).
- Verify rights to display, combine, attribute, retain and cache provider data. Confirm applicable Jupiter organization bucket and gateway limits, cross-environment allocation, exact-mint field coverage, allowed latency evidence, verified observation recency and raw/scaled units. Keep unsupported fields unavailable. [Provider validation](../jupiter-market-data-provider-validation.md)
- Obtain separate approval for activation, then validate the intended deployment and request budgets with authorized read-only traffic and the scoped database. Preserve the shared API, TradingView, SEC EDGAR, Privy and Swap V2. Use the [reversible cutover](../jupiter-web-cutover.md) to restore CoinGecko if coverage, compatibility, isolation, latency, quotas or rights fail.
