# Inactive Jupiter market observation cache

[#300](https://github.com/franRappazzini/debro-app/issues/300) adds fixture-tested caching and optional admission for future indicative market adapters. Production consumers continue to read CoinGecko. No routes, environment settings, credentials, trading policy or database schema change in this slice.

## Existing ownership

- `lib/data/queries.mts` owns the browser catalog and targeted TanStack Query data. `app/broker/market-query.ts` gives the existing client refresh loop a shared foreground owner. `lib/data/refresh-loop.mts` retains visibility, cancellation and backoff behavior. Session and wallet state also remain on existing private cache paths.
- `lib/market-data/coingecko/adapter.mts` continues to resolve current readings through its existing dataset cache. The observation cache in this slice is for the planned Jupiter market adapters. The active web queries still share CoinGecko data within the authenticated session.
- `lib/transactions/jupiter-request-coordinator.mts` continues to own Jupiter main-bucket admission, reserve, cooldown and recovery. The canary constructs it with an environment-scoped row from `jupiter-postgres-quota.mts`. Sharing a provider organization across environments requires proof that optional requests and trading use the same actual quota scope. The new transport takes the existing coordinator as a required argument and always uses optional admission. It fails closed on coordinator errors.

## Cache contract

Create one cache per provider, schema, network, dataset and price basis per server instance. Each entry adds the exact mint. Full and targeted reads share the cache instance and any in-flight loading per mint. Misses are deduplicated, sorted into provider batches and bounded by configurable concurrency and entry limits. Default concurrency is three per cache and the default entry and pending limits are 512 each. Results keep the caller's first distinct mint order.

| Dataset | Reuse fresh retrieval for | Maximum total age | Provider batch |
| --- | ---: | ---: | ---: |
| Price | 60s | 15m | 50 |
| Stats | 5m | 15m | 100 |
| Metadata | 24h | 24h | 100 |
| Confirmed omission | 60s | 60s | Same as dataset |

Verified provider observation time can shorten the freshness and retention window. A provider ordering reference such as a block ID is carried separately. A row with unknown provider observation time is fresh only in the retrieval sense and its recency or valuation compatibility must be assessed by the consuming adapter. An older provider observation cannot replace a newer one even if it was fetched later. Stale values preserve the original timestamps. A successful batch may contain valid observations, confirmed omissions and transient failures. Only an explicit confirmed omission enters the negative cache. A transport failure, malformed row, unexplained missing result, quota denial or unavailable coordinator may fall back to an existing bounded stale observation. An aborted consumer detaches independently and a batch aborts when all consumers leave.

Observation storage and single flight are local to one server instance. The organization quota is shared only wherever the same PostgreSQL database and scope are explicitly used. Another cold instance can request the same public data again. There is no shared observation database or historical archive.

## Request evidence

- The controlled test loads the 108 admitted registry mints plus the SOL and USDC references. A cold price read makes three calls of 50, 50 and 10 mints, and a cold enrichment read makes two calls of 100 and 10 mints. The warm full read, detail read and two wallet holdings reads add zero market-provider calls for fresh public data on the same instance.
- A cold targeted read costs one request per needed provider dataset. A cold full read with enrichment deferred costs three. A complete cold read costs five before retries. Per-request transient retry is bounded to one and shares the original five-second budget. Responses with 429 and deferred admissions permit no repeated upstream GET in that operation. These are fixture requests, not a production latency or entitlement measurement.
- The disposable PostgreSQL regression creates two connections to the existing table. At a fixture allowance of five requests, six concurrent optional reads dispatch four requests, and the interactive request can acquire the fifth slot. A separate run verifies a 429 cooldown is visible to the other connection and blocks its provider dispatch. The baseline trading regression still checks order inspection, quota, user isolation, dispatch, reconciliation and failure handling.

Provider terms, effective organization quotas and permitted credential scopes must be confirmed before any market traffic is enabled. The Owner must also verify database isolation before database-backed Preview acceptance. Keep unsupported price basis and field semantics unavailable. An activation change requires its own Owner decision.

Rollback consists of reverting the inactive cache and optional transport plus their fixtures. The existing data path requires no rollback, migration or deployment changes.
