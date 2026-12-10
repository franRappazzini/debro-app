# EDGAR snapshots and fundamentals API

Read-only corporate research data for the protected app. EDGAR is never used for token prices, trading, holdings or settlement, and no UI request triggers a SEC fetch. Snapshots live in their own `debro_edgar` schema, independent of the financial operation journals, reservations and receipts. Only the `gecko-mainnet` environment with `DEBRO_CANARY_NETWORK=mainnet` may use `DEBRO_CANARY_DATABASE_URL`; every other environment reports `storage_unavailable` and makes no SEC request (`lib/edgar/snapshots/config.mts`).

## Storage and migration

`db/migrations/0009_edgar_snapshots.sql` is additive and creates:

| Table | Purpose |
| --- | --- |
| `debro_edgar.security_mapping` | Current asset → verified registrant mapping, catalog identity, status, eligibility and taxonomy profile. One row per `asset_id`. |
| `debro_edgar.issuer_snapshots` | Issuer-level compact fundamentals and filing metadata by `(cik, methodology_version)`. Fundamentals and filings carry separate check/build/attempt timestamps and error states. |
| `debro_edgar.ingestion_progress` | Durable resumable checkpoint per registrant: `pending`/`complete`/`partial`/`failed`, reason and next safe retry. |
| `debro_edgar.provider_control` | Single shared cooldown and next-allowed time for the SEC request budget. |

The schema is validated against disposable PostgreSQL:

```sh
bash scripts/check-edgar-postgres.sh
```

`db/migrations/0010_edgar_refresh_passes.sql` is a second additive migration used by the bounded refresh worker: it adds `ingestion_progress.facts_evidence`/`facts_attempts` (durable last successfully processed filing evidence and consecutive index-lag attempt count for retry cadence) and `refresh_passes` (fixed work set, remaining work and sanitized summary per scheduled slot). It adds columns and a table; it rewrites no existing row. Apply `0009_edgar_snapshots.sql` first (schema and base tables) and `0010_edgar_refresh_passes.sql` second (it depends on the `debro_edgar` schema and `ingestion_progress`); if 0009 is already present, apply only 0010. When the existing `debro_canary_runtime` role is present, 0010 grants it schema usage, `SELECT`/`INSERT`/`UPDATE` on the snapshot and pass tables, and `SELECT`/`UPDATE` on `provider_control`; it grants no DDL, ownership, `DELETE` or `TRUNCATE`.

**Owner-only live action:** apply `0009_edgar_snapshots.sql` and then `0010_edgar_refresh_passes.sql` to the gecko-mainnet database (`DEBRO_CANARY_DATABASE_URL`) once, before the first ingestion and read. Rollback of 0010 is `DROP TABLE debro_edgar.refresh_passes; ALTER TABLE debro_edgar.ingestion_progress DROP COLUMN facts_evidence, DROP COLUMN facts_attempts;` (and the corresponding runtime grants) after confirming no ingestion is running. Until the migrations are applied, `GET /api/assets/{assetId}/fundamentals` returns `storage_unavailable` (a sanitized `503` is returned if the database is unreachable) and ingestion fails closed. The refresh CLI reports `migration_required` instead of writing.

## Controlled refresh

SEC network ingestion has one controlled implementation, invoked by bounded CLIs. Do not start it from a web request, a second host, or in parallel with another run. The manual 1–3 registrant path remains:

```sh
node --env-file=.env.local scripts/ingest-edgar.mts 3
node --env-file=.env.local scripts/ingest-edgar.mts 3 --assets=mstrx,strcx --mode=full
```

Requirements: `SEC_EDGAR_USER_AGENT` (organization plus a real monitored email), `DEBRO_ENVIRONMENT=gecko-mainnet`, `DEBRO_CANARY_NETWORK=mainnet`, `DEBRO_CANARY_DATABASE_URL`.

Each manual invocation processes at most 3 distinct registrants (reference issuers first), so coverage grows in bounded batches. The command:

- takes a PostgreSQL advisory transaction lock and rejects an overlapping run (`edgar_ingestion_busy`);
- honors a shared one-second minimum interval and the persisted cooldown (`edgar_cooldown`), returning `nextSafeRun`;
- deduplicates by CIK, so assets that share a registrant fetch one issuer snapshot;
- writes a durable `ingestion_progress` checkpoint and skips registrants whose `retry_after` has not elapsed;
- atomically replaces only identity-verified, structurally valid snapshots, retaining last-good values on a malformed or failed response;
- returns per-asset state (`populated`, `partial`, `pending`, `unsupported`, `unmapped`, `failed`) with reason and `retryAt`, plus total/reconciliation counts.

Repeat the command until `counts.pending` reflects only registrants deliberately left for later; the JSON output is the coverage reconciliation. Rate limits, retries, `Retry-After`, response-size bounds and timeouts are handled inside the SEC client (`lib/edgar/client.mts`). An unrepresentable `Retry-After` fails closed as an indefinite cooldown and is surfaced as `nextSafeRun: "indefinite"`.

### Bounded scheduled refresh

`scripts/refresh-edgar.mts` is the bounded pass runner for the twice-weekly policy. It uses the same catalog, coordinator, SEC client, snapshots and diagnostics as the manual path; it is not a second ingestion path. It holds the same advisory lock (1839180137) for the whole pass at session level while each bounded batch commits in its own transaction, so progress survives cancellation, timeout or interruption and a manual run cannot overlap it.

```sh
node --env-file=.env.local scripts/refresh-edgar.mts --mode=full
node --env-file=.env.local scripts/refresh-edgar.mts --mode=incremental
node --env-file=.env.local scripts/refresh-edgar.mts --mode=full --assets=mstrx,strcx
```

Optional bounds: `--max-registrants=N`, `--batch-size=N`, `--max-batches=N`, `--max-duration-ms=N`. `--batch-size` defaults to 3 and `--max-duration-ms` to 10 minutes. Without explicit `--max-registrants`/`--max-batches`, one invocation covers the current catalog work set; explicit values (at most 500 registrants/batches) bound it further. Targeted (`--assets=...`) refreshes honor the same persisted failure backoff and explicit bounds. The fixed work set for a scheduled slot is stored in `refresh_passes`. Repeated bounded invocations for the same slot resume its remaining work, so an entire scheduled pass can complete in several calls on the same day without waiting for another scheduled day. A pass belongs to its slot: an unfinished pass from an earlier slot is marked `incomplete`/`superseded` and is never resumed by a later slot. A changed catalog identity for an asset already represented in the pass joins the remaining work; a genuinely new catalog asset enters the next scheduled slot. Before processing, the pass runs the same catalog identity preflight as the manual batch path (changed CIKs, ambiguous mappings, unresolved identities), while a transient registry no-match keeps an unchanged verified mapping. An explicit `--mode=full|incremental` is a manual request and re-opens an already completed slot; a scheduled invocation without an explicit mode remains idempotent for a completed slot. Output is a sanitized JSON summary (mode, slot, checked/processed/updated/unchanged/failed/deferred registrants, supported asset counts, remaining work, reason, elapsed time, SEC request count). Raw SEC payloads, connection strings and credentials are never printed.

Retry-exhausted or otherwise unresolved registrants stay in the pass's remaining work and are reported as deferred; they are never counted as successfully reconciled or used to mark the pass complete. Persisted failure backoff (`retry_after` for a `failed`/`partial` registrant) is honored on the first and resumed attempts, while a healthy registrant's display-TTL retry time does not suppress the Monday/Thursday cadence. If SEC's Company Facts index lags a saved filing, the prior successfully processed evidence stays pending (even after the bounded retry count), last-good fundamentals remain readable but stale, and the filing is retried on a later invocation.

The pass returns `complete`, `incomplete` (resumable budget exhaustion or unresolved retry), `deferred` (provider cooldown or retry backoff with `nextSafeRun`) or `busy`. No cron or scheduler is enabled by this document; the scheduler workflow and its Owner activation are a separate dependent issue.

### Scheduling policy

Monday 04:00 UTC is a full reconciliation of Submissions and Company Facts for every verified catalog registrant. Thursday 04:00 UTC refreshes Submissions and fetches Company Facts only for new/amended relevant filings, missing/current-version data or unresolved attempts; a missed Monday reconciliation is caught up when overdue. Ratios are rebuilt with the facts, not by a separate job. gecko-mainnet is a protected Preview and Vercel Cron does not run for Preview deployments; do not add a Preview cron or a new paid scheduler without Owner approval.

Freshness defaults (`lib/edgar/snapshots/read.mts`) are display thresholds, not the scheduler's eligibility intervals:

| Data | Default TTL | Override |
| --- | --- | --- |
| Filing metadata (Submissions) | 96 hours | `SEC_EDGAR_FILINGS_FRESH_MS` |
| Company Facts / fundamentals | 8 days | `SEC_EDGAR_FACTS_FRESH_MS` |
| Security → issuer mapping | 30 days | `SEC_EDGAR_MAPPING_FRESH_MS` |

Overrides must be whole milliseconds between 1 hour and 90 days. `readSnapshot` also compares the stored `methodology_version`; a version change marks existing fundamentals `stale` (`methodology_version_changed`) without erasing them, and they refresh on the next due ingestion. An expired security→issuer mapping marks the response `stale` with `mapping_stale` but still returns independently fresh fundamentals and filings; it does not blank them. A valid older reporting period is not stale by itself: the thresholds apply to successful checks, snapshot builds and attempts separately, and the last-good values remain readable.

### Runtime database role and connection

Unattended refresh must not write as `neondb_owner`. The CLI validates `current_database()`/`current_user()` before writing and refuses the provider owner role; optional `SEC_EDGAR_EXPECTED_DATABASE` and `SEC_EDGAR_EXPECTED_ROLE` pin the deployment identity (for example `SEC_EDGAR_EXPECTED_ROLE=debro_canary_runtime`). Use the existing least-privilege `debro_canary_runtime` role rather than creating another runtime identity. Migration `0010` grants it `USAGE` on the `debro_edgar` schema, `SELECT`/`INSERT`/`UPDATE` on `security_mapping`, `issuer_snapshots`, `ingestion_progress` and `refresh_passes`, and `SELECT`/`UPDATE` on `provider_control` when the role exists. It needs no table ownership, DDL, `DELETE` or `TRUNCATE`; advisory-lock functions are available to ordinary roles.

The bounded pass takes a **session-level** PostgreSQL advisory lock (`1839180137`) on one reserved connection for its whole lifetime, while each batch commits on another. `DEBRO_CANARY_DATABASE_URL` must therefore be a direct PostgreSQL connection (or a session-pooling endpoint), not a transaction-pooling endpoint that can move statements between server sessions; the pool must allow at least two connections. The manual coordinator uses the same lock identity, so the two paths cannot overlap. The gecko-mainnet guard in `lib/edgar/snapshots/config.mts` is unchanged: only `gecko-mainnet` with `DEBRO_CANARY_NETWORK=mainnet` may use `DEBRO_CANARY_DATABASE_URL`.

### Measured fixture cost (no live ingestion)

Deterministic fixtures measured on 2026-12-09: a full pass over three registrants used **7 SEC calls** (1 registry, 3 Submissions, 3 Company Facts) and a Thursday no-change pass used **4** (1 registry, 3 Submissions). At the client's one-second minimum interval, a full catalog pass of 88 registrants is approximately 177 calls ≈ 3 minutes and an incremental no-change pass approximately 89 calls ≈ 1.5 minutes, before local processing. A twice-weekly schedule is therefore estimated well under 20 private-repo Actions minutes per month (2,000 free minutes). These are estimates derived from fixture call counts, not a live benchmark.

## Read API

`GET /api/assets/{assetId}/fundamentals` returns the compact snapshot for one verified catalog asset.

- Authenticated with the existing Privy session conventions (`lib/auth/server.ts`); unauthenticated requests receive `401`, an unconfigured verifier `503`. No funded wallet is required and no auth policy is changed.
- The asset is resolved from the verified catalog on the server; arbitrary CIK, URL and client mappings are rejected. Unknown asset → `404`, any query string → `400`.
- No SEC fetch and no retry loop occur on read; the route only reads the shared snapshot.
- Headers are private (`lib/portfolio/api.mts` `privateHeaders`). No raw SEC payload, secret, wallet or session data is returned.
- A bounded per-instance abuse guard keyed on the verified identity returns `429` with `Retry-After`; the database pool uses bounded connections and connection lifetime.

Response status is one of `available`, `stale`, `pending`, `unsupported`, `unavailable` or `ambiguous`, with `reason` where relevant (including `mapping_stale`). `fundamentals` and `filings` carry independent `status` (`available`/`stale`/`pending`/`unavailable`) and `reason`, so a filings failure does not erase fundamentals or vice versa. `fundamentals.data` is the deduplicated, chart-ready #205 payload: versioned issuer, currency, as-of/built-at, annual/quarterly/TTM series, current/prior TTM, and deduplicated `sources`/`formulas`/`nodes` with exact period, unit, status and provenance. `filings.data` is a bounded, newest-first, deduplicated list with validated canonical SEC archive URLs. Clients render these values; they do not reconstruct quarters, TTM, growth or ratios.

## Recovery and evidence

- Failed or malformed upstream responses keep the prior valid snapshot and mark it `stale` with `refresh_failed`; progress records the reason and retry time. Fix the cause and rerun the CLI.
- A shared-registrant asset (for example two share classes) reuses the issuer snapshot but retains its own security identity and share-class comparability.
- Errors are bounded diagnostics; upstream bodies, contacts and credentials are never logged.

Controlled disposable verification on 2026-12-08 (real read-only SEC, temporary PostgreSQL, migration `0009` applied): three runs of `scripts/ingest-edgar.mts 3` reconciled **108** catalog assets, **88** distinct registrant candidates, and populated **8** issuers across runs (`populated` 3 → 6 → 8), confirming resume and idempotency beyond the five reference issuers. A representative compact issuer payload is well under 250 KB. Unit and integration coverage: `tests/edgar/*.test.mts`; disposable persistence and coordination: `bash scripts/check-edgar-postgres.sh`.

## Methodology 1.1 backfill

No schema migration is required. The existing coordinator and shared rate budget remain the only refresh path. Methodology 1.1 attempts supported facts for verified company registrants regardless of profile; it does not infer an IFRS conversion, a fund statement, a filing period, or identity. Current-schema 1.0 snapshots remain readable as stale while the bounded refresh rebuilds them. A previously complete issuer without a 1.1 attempt is selectable even if its former retry time is in the future; after an attempt the ordinary retry schedule applies.

The pre-backfill [per-asset baseline](evidence/edgar-issuer-audit/2026-12-09-pre-backfill.json) was captured at 2026-12-09 18:49 UTC from the live EDGAR tables in a read-only, repeatable-read transaction. It covers all 108 verified catalog assets and records 55 methodology 1.0 snapshots with metric counts and IDs. The quarantine flag takes precedence over any historical mapping in that record. No snapshot or provider-control row was changed.

For Owner-controlled live acceptance, check that no other ingestion is running, then run the following command **sequentially**, saving each full JSON response under a distinct filename. The shell redirects only the command's JSON output; do not put credentials in output or command arguments. Do not start this until the Owner authorizes live ingestion.

```sh
node --env-file=.env.local scripts/ingest-edgar.mts 3 > edgar-backfill-batch-001.json
```

Use a new batch number on each subsequent invocation. Wait until the returned `nextSafeRun` and each relevant `retryAt`; stop and investigate failures or an indefinite cooldown rather than resetting provider controls. Continue until every candidate has been attempted or has an explicit remaining reason and retry time. Preserve the batch responses and compare each final asset's identity, state and `metricCount` with the baseline; investigate differences, identity changes and unsupported formats. The initial baseline includes metric IDs as well as counts; the batch output reports the count of supported metric IDs. Do not run concurrent workers, alter credentials, or migrate live data. Verify a refreshed specialized issuer, an existing 1.0 fallback, a filing-only issuer, and XOMx/VIDAx through the authenticated Research flow before recording acceptance. No live backfill was run for this change.

For a bounded targeted refresh use, for example, `node --env-file=.env.local scripts/ingest-edgar.mts 3 --assets=mstrx,strcx` (add `--mode=full` to force a facts reconciliation). The same coordinator, catalog identity verification, CIK deduplication and retry times apply; include related share classes together to refresh their mappings in the same batch. The result's coverage only describes the selected IDs. Omit `--assets` for a catalog-wide bounded batch. For a resumable catalog-wide pass use `scripts/refresh-edgar.mts` as documented above.
