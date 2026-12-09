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

**Owner-only live action:** apply `0009_edgar_snapshots.sql` to the gecko-mainnet database (`DEBRO_CANARY_DATABASE_URL`) once, before the first ingestion and read. It is additive: no existing schema, table or row is altered. Rollback, if ever required, is `DROP SCHEMA debro_edgar CASCADE` after confirming no ingestion is running; no other environment depends on it. Until the migration is applied, `GET /api/assets/{assetId}/fundamentals` returns `storage_unavailable` (a sanitized `503` is returned if the database is unreachable) and ingestion fails closed.

## Controlled refresh

SEC network ingestion has one controlled path, a manual CLI. Do not start it from a web request, a second host, or in parallel with another run.

```sh
node --env-file=.env.local scripts/ingest-edgar.mts 3
```

Requirements: `SEC_EDGAR_USER_AGENT` (organization plus a real monitored email), `DEBRO_ENVIRONMENT=gecko-mainnet`, `DEBRO_CANARY_NETWORK=mainnet`, `DEBRO_CANARY_DATABASE_URL`.

Each invocation processes at most 3 distinct registrants (reference issuers first), so coverage grows in bounded batches. The command:

- takes a PostgreSQL advisory transaction lock and rejects an overlapping run (`edgar_ingestion_busy`);
- honors a shared one-second minimum interval and the persisted cooldown (`edgar_cooldown`), returning `nextSafeRun`;
- deduplicates by CIK, so assets that share a registrant fetch one issuer snapshot;
- writes a durable `ingestion_progress` checkpoint and skips registrants whose `retry_after` has not elapsed;
- atomically replaces only identity-verified, structurally valid snapshots, retaining last-good values on a malformed or failed response;
- returns per-asset state (`populated`, `partial`, `pending`, `unsupported`, `unmapped`, `failed`) with reason and `retryAt`, plus total/reconciliation counts.

Repeat the command until `counts.pending` reflects only registrants deliberately left for later; the JSON output is the coverage reconciliation. Rate limits, retries, `Retry-After`, response-size bounds and timeouts are handled inside the SEC client (`lib/edgar/client.mts`). An unrepresentable `Retry-After` fails closed as an indefinite cooldown and is surfaced as `nextSafeRun: "indefinite"`.

### Scheduling

Vercel Cron runs only on production deployments; it does not run for Preview deployments. gecko-mainnet is a protected Preview, so there is **no automatic refresh** and this runbook does not claim one. Refresh is the explicit CLI above. Do not add a Preview cron or a new paid scheduler without Owner approval. Freshness defaults (`lib/edgar/snapshots/read.mts`):

| Data | Default TTL | Override |
| --- | --- | --- |
| Filing metadata (Submissions) | 6 hours | `SEC_EDGAR_FILINGS_FRESH_MS` |
| Company Facts / fundamentals | 24 hours | `SEC_EDGAR_FACTS_FRESH_MS` |
| Security → issuer mapping | 30 days | `SEC_EDGAR_MAPPING_FRESH_MS` |

Overrides must be whole milliseconds between 1 hour and 90 days. `readSnapshot` also compares the stored `methodology_version`; a version change marks existing fundamentals `stale` (`methodology_version_changed`) without erasing them, and they refresh on the next due ingestion. An expired security→issuer mapping marks the response `stale` with `mapping_stale` but still returns independently fresh fundamentals and filings; it does not blank them.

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

For a bounded targeted refresh use, for example, `node --env-file=.env.local scripts/ingest-edgar.mts 3 --assets=mstrx,strcx`. The same coordinator, catalog identity verification, CIK deduplication and retry times apply; include related share classes together to refresh their mappings in the same batch. The result's coverage only describes the selected IDs. Omit `--assets` for a catalog-wide reconciliation.
