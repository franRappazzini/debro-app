# EDGAR refresh workflow operations

`.github/workflows/edgar-refresh.yml` is the Owner-controlled, twice-weekly SEC EDGAR refresh for the
protected DeBro deployment. It was prepared for issue #229 and is **not active**: the scheduler is
not enabled, no secret or environment has been created, and no live scheduled run has been accepted.

The workflow lives on `main` because GitHub only runs scheduled workflows from the default branch. It
checks out an immutable, reviewed worker revision from `gecko-mainnet` and runs only
`scripts/refresh-edgar.mts`; it does not build or deploy the app and does not promote application code
into `main`. The worker, its pass semantics and the database schema are documented in
[`docs/edgar-snapshots.md`](https://github.com/franRappazzini/debro-app/blob/gecko-mainnet/docs/edgar-snapshots.md)
on `gecko-mainnet`.

## Schedule and mode mapping

| Trigger | Mode | Behaviour |
| --- | --- | --- |
| `0 4 * * 1` (Monday 04:00 UTC) | full | Weekly reconciliation of Submissions and Company Facts for every verified catalog registrant. |
| `0 4 * * 4` (Thursday 04:00 UTC) | incremental | Submissions refresh; Company Facts only for new/amended relevant filings, missing/current-version data or unresolved attempts. An overdue Monday reconciliation is caught up as a full pass. |
| Manual `workflow_dispatch` | `full`, `incremental` or `targeted` | Same runner. `targeted` requires `assets` and refreshes only those catalog assets. |

Scheduled runs deliberately do **not** pass `--mode`. The worker derives the mode from the current
Monday/Thursday slot, and a repeated scheduled run for an already completed slot returns the stored
pass instead of redoing it (normally with no SEC call; if an older pass is still active, the worker
may perform one registry read before returning the completed slot). An explicit manual `--mode` is a
request to re-open a completed slot; that is intentional for manual refreshes but must never happen
on a schedule.

## Worker pin and update process

The workflow pins `EDGAR_WORKER_SHA` to a full 40-character commit SHA on `gecko-mainnet`
(currently `c296c5f9fc938870e6ee7d79d5410ca1c03ed120`, the merged bounded-refresh worker from PR
#235). `actions/checkout` checks out exactly that revision and the next step compares `git rev-parse
HEAD` with the pin before installing dependencies. No branch name, tag or pull-request ref is used.

To update the pin:

1. Confirm the new `gecko-mainnet` revision is reviewed, merged and contains
   `scripts/refresh-edgar.mts` and `lib/edgar/snapshots/refresh.mts`.
2. Change only `EDGAR_WORKER_SHA` in a reviewed PR to `main` (this is a governance file, so the Owner
   merges it manually).
3. Run a manual dry run first, then a bounded live smoke run after the Owner authorizes it.
4. Record the verified SHA and the reason for the update in the PR/issue.

Action dependencies are pinned to the v4 tag commits resolved on 2026-12-09
(`actions/checkout`, `actions/setup-node`, `actions/upload-artifact`). Update them the same way when
required.

## Owner setup (exact names)

1. **Environment**: Settings → Environments → create `edgar-refresh`.
   - Deployment branches and tags: restrict to `main` only (the scheduled workflow runs from
     `main`).
   - **Do not add required reviewers.** A required reviewer would hold every scheduled run for an
     interactive approval. The environment is protected by the branch restriction, the
     Owner-controlled enable flag and the runtime role; the Owner activates it deliberately.
2. **Environment secrets** on `edgar-refresh`:
   - `EDGAR_DATABASE_URL` — direct (or session-pooling) PostgreSQL connection for the existing
     least-privilege `debro_canary_runtime` role on the gecko-mainnet database. Never
     `neondb_owner`. The pool must allow at least two connections because the pass reserves one
     session-level advisory-lock connection while batch transactions commit on another.
   - `SEC_EDGAR_USER_AGENT` — the existing SEC User-Agent (organization plus a real monitored
     email).
3. **Optional repository variable**: `EDGAR_EXPECTED_DATABASE` — the exact database name to pin in
   addition to the runtime role. If unset, only the role is pinned.
4. **Enable flag**: repository variable `EDGAR_REFRESH_ENABLED`.
   - Unset or `false` (default): scheduled runs and live manual runs are skipped; manual dry runs
     still work.
   - `true`: the Owner has authorized scheduled execution and live bounded runs.
5. Confirm migration `0010_edgar_refresh_passes.sql` has been applied and `debro_canary_runtime`
   has the granted DML privileges before enabling. The workflow's read-only preflight checks
   `current_user`, the expected database, schema usage, the pass/progress tables and required DML;
   it never alters roles, grants, credentials or schema.
6. Confirm no #226 live backfill or acceptance run is in progress before enabling. The advisory lock
   prevents overlapping ingestion, but the Owner should not schedule a competing pass.

No trading, Privy, wallet or signing secret is exposed to this workflow.

## Enable, disable and manual runs

- **Disable**: set `EDGAR_REFRESH_ENABLED` to `false` (or delete it), or disable the workflow in the
  Actions UI. A run already holding the advisory lock finishes or is bounded by its timeout; the
  concurrency group does not cancel it.
- **Manual dry run** (default): Actions → EDGAR refresh → Run workflow with `dry_run` checked. It
  checks out and verifies the pinned revision, validates mode/assets/bounds and prints the exact
  command without installing dependencies or connecting to the database.
- **Manual live run**: uncheck `dry_run` while `EDGAR_REFRESH_ENABLED=true`. Choose `full`,
  `incremental` or `targeted` (with comma-separated asset IDs, maximum 50). Optional bounds:
  `max_registrants` 1–500, `batch_size` 1–10, `max_batches` 1–500, `max_duration_ms`
  1000–600000. The workflow caps `max_duration_ms` at 10 minutes so three bounded invocations
  stay inside the 45-minute job timeout; the underlying CLI itself accepts up to 60 minutes.
- Inputs are passed through environment variables and validated as integers, enums or strict asset
  IDs before use; they are never interpolated into a shell command.

## Bounded continuation and outcomes

Each invocation is bounded to 10 minutes by default and the job to 45 minutes. An `incomplete` pass
is resumed up to twice (three bounded invocations in total) in the same job; each invocation resumes
the same slot's durable `refresh_passes` work set, so no work is repeated and no new pass is created. Before each resume the
workflow waits a short fixed two-second interval: the coordinator persists `next_allowed_at = now +
1 second` when a pass ends, and a real SEC cooldown or `Retry-After` remains authoritative in the
worker, which returns `deferred` instead of making requests while one is active. Targeted runs stop
after one invocation because they have no durable pass to resume.

| Result | Workflow behaviour |
| --- | --- |
| `complete` | Success. The pass may already have been complete (idempotent repeated run). |
| `deferred` | Warning, exit 0. Provider cooldown or registrant retry backoff; `nextSafeRun` is reported. Remaining work stays in the pass. |
| `busy` | Warning, exit 0. Another EDGAR ingestion (manual CLI or another workflow run) holds advisory lock `1839180137`. |
| `incomplete` after all bounded invocations | Failure. Remaining work is preserved in the pass for a later run. |
| Migration/role/connection/provider failure | Failure with a sanitized diagnostic; no raw payload or credential is printed. |

A successful process exit is not a claim of complete catalog coverage. The workflow summary reports
per-invocation registrant counts (processed, checked, updated, unchanged, failed, deferred,
remaining), reason, `nextSafeRun`, elapsed time and SEC call count. The uploaded sanitized JSON
artifact additionally contains per-pass asset coverage.

## Inspecting coverage and recovering

The step summary shows each invocation. The sanitized JSON summaries are retained as a workflow
artifact for 14 days. For deeper read-only inspection, use an authorized SQL client (no credentials
in commands or issue text):

```sql
SELECT slot, mode, requested_mode, status, reason, updated_at, completed_at,
       jsonb_array_length(remaining) AS remaining,
       summary->'registrants' AS registrants,
       summary->'assets' AS assets
FROM debro_edgar.refresh_passes
ORDER BY slot DESC
LIMIT 10;
```

```sql
SELECT state, reason, count(*)
FROM debro_edgar.ingestion_progress
GROUP BY state, reason
ORDER BY state, reason;
```

Recovery guidance:

- **Missed scheduled pass**: dispatch a manual `full` run, or wait for Thursday, which upgrades to a
  full reconciliation when the weekly pass is overdue.
- **Incomplete pass in the same slot**: re-run the job or dispatch a manual run for the same mode; the
  worker resumes the slot's remaining work. Explicit manual mode re-opens a completed slot only.
- **Deferred**: wait until `nextSafeRun`, then re-run. Do not reset provider controls.
- **Busy**: wait for the manual or automatic run holding the lock; do not start a competing worker.
- **Indefinite cooldown**: investigate the SEC rate-limit event with the Owner. Never clear
  `provider_control` without explicit Owner authorization.
- **Superseded pass**: a pass from an earlier slot is marked `incomplete`/`superseded`; the next full
  reconciliation covers the catalog. Review its summary before assuming anything was lost.

## Cost estimate

From the #228 deterministic fixture measurements (no live benchmark): a full pass over 88
registrants is about 177 SEC calls (~3 minutes at the one-second minimum interval) and an
incremental no-change pass about 89 calls (~1.5 minutes), before local processing. Adding checkout
and `npm ci`, a twice-weekly schedule is estimated at well under an hour of private-repository
Actions time per month (2,000 free minutes included). The workflow runs one job, does not build the
Next.js app and uploads only small JSON summaries. The Owner decides activation and budget.

## Verification status

Prepared and locally verified: YAML parsing, trigger/mode mapping, input validation, disabled-by-default
condition, fixed-SHA checkout, read-only token permissions, concurrency, bounded failure handling and
secret placement. Not verified: live database connection, SEC ingestion, scheduled execution and
authenticated Research reads. Those are Owner-authorized acceptance steps after activation and are
tracked by issue #229; no live run was performed while preparing this workflow.
