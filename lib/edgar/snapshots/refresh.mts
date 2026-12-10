import type postgres from 'postgres';
import { verifiedAssets } from '../../market-data/verified-assets.mts';
import { resolve, type Security } from '../identity.mts';
import type { RegistryRow } from '../schema.mts';
import type { PassContext } from './coordinator.mts';
import { freshnessConfig } from './read.mts';
import { coverageFor } from './ingest.mts';
import { groupByRegistrant, preflightCatalogIdentity, processRegistrant, terminalFactReasons, type BuildSnapshot, type ProcessResult } from './process.mts';
import { writeMapping } from './write.mts';
import { FULL_REFRESH_INTERVAL_MS, latestRefreshSlot, prioritizeRegistrants } from './selection.mts';

export type RefreshMode = 'full' | 'incremental';
export type RefreshRequest = {
  mode?: RefreshMode;
  assets?: string[];
  securities: Security[];
  now: Date;
  env: Record<string, string | undefined>;
  maxRegistrants?: number;
  batchSize?: number;
  maxBatches?: number;
  maxDurationMs?: number;
  maxAttemptsPerRegistrant?: number;
  buildSnapshot?: BuildSnapshot;
};
export type RegistrantCounts = { workSet: number; processed: number; checked: number; updated: number; unchanged: number; failed: number; skipped: number; deferred: number; remaining: number };
export type RefreshSummary = {
  status: 'complete' | 'incomplete' | 'deferred' | 'registry_unavailable';
  mode: RefreshMode;
  requestedMode: RefreshMode;
  slot: string | null;
  reason: string | null;
  nextSafeRun: string | null;
  resumed: boolean;
  alreadyComplete: boolean;
  registrants: RegistrantCounts;
  assets: Record<string, number>;
  secCalls: number;
  elapsedMs: number;
};

type Remaining = { cik: string; attempts: number };
type StoredSummary = { mode: RefreshMode; requestedMode: RefreshMode; registrants: RegistrantCounts; assets: Record<string, number>; reason: string | null; invocations: number; elapsedMs: number; secCalls: number };
type PassRow = { slot: Date; mode: RefreshMode; requested_mode: RefreshMode; started_at: Date; updated_at: Date; completed_at: Date | null; status: 'running' | 'complete' | 'incomplete' | 'deferred'; reason: string | null; work: string[]; remaining: Remaining[]; summary: StoredSummary | null };

const defaults = { batchSize: 3, maxDurationMs: 10 * 60 * 1000, maxAttemptsPerRegistrant: 3 };
const emptyCounts = (): RegistrantCounts => ({ workSet: 0, processed: 0, checked: 0, updated: 0, unchanged: 0, failed: 0, skipped: 0, deferred: 0, remaining: 0 });
const json = (sql: postgres.Sql | postgres.TransactionSql, value: unknown) => sql.json(JSON.parse(JSON.stringify(value)));
const retryTime = (value: Date | string | null | undefined) => value == null ? null : new Date(value).getTime();
// A partial checkpoint for an unsupported/no-evidence issuer is a terminal
// diagnostic, not a failure waiting for backoff.
const retryableProgress = (state: string | null | undefined, reason: string | null | undefined) => state === 'failed' || (state === 'partial' && !terminalFactReasons.has(reason ?? ''));

function storedSummary(pass: PassRow): StoredSummary {
  return pass.summary ?? { mode: pass.mode, requestedMode: pass.requested_mode, registrants: { ...emptyCounts(), workSet: pass.work.length, remaining: pass.remaining.length }, assets: {}, reason: pass.reason, invocations: 0, elapsedMs: 0, secCalls: 0 };
}
function publicSummary(pass: PassRow, summary: StoredSummary, extra: Partial<RefreshSummary> = {}): RefreshSummary {
  return { status: pass.status === 'running' ? 'incomplete' : pass.status, mode: pass.mode, requestedMode: pass.requested_mode, slot: new Date(pass.slot).toISOString(), reason: pass.reason, nextSafeRun: null, resumed: false, alreadyComplete: false, registrants: summary.registrants, assets: summary.assets, secCalls: summary.secCalls, elapsedMs: summary.elapsedMs, ...extra };
}

async function providerReadiness(control: postgres.Sql): Promise<{ ready: boolean; nextSafeRun: string | null }> {
  const [row] = await control<{ ready: boolean; retry_at: Date | null; indefinite: boolean }[]>`SELECT now()>=GREATEST(next_allowed_at,cooldown_until) AS ready,
    CASE WHEN isfinite(GREATEST(next_allowed_at,cooldown_until)) THEN GREATEST(next_allowed_at,cooldown_until) END AS retry_at,
    NOT isfinite(GREATEST(next_allowed_at,cooldown_until)) AS indefinite FROM debro_edgar.provider_control WHERE id=true`;
  return { ready: !!row?.ready, nextSafeRun: row?.indefinite ? 'indefinite' : row?.retry_at?.toISOString() ?? null };
}

async function ensurePass(tx: postgres.TransactionSql, input: { requestedMode: RefreshMode; now: Date; groups: Map<string, Security[]>; force?: boolean }): Promise<{ pass: PassRow; alreadyComplete: boolean; resumed: boolean }> {
  const at = input.now.toISOString(), slot = latestRefreshSlot(input.now).slot;
  // Each scheduled slot owns its pass. An unfinished pass from an earlier slot
  // must not consume the current slot's bounded invocation; its work set is
  // rebuilt from the current catalog by the next pass.
  await tx`UPDATE debro_edgar.refresh_passes SET status='incomplete',reason='superseded',updated_at=${at}::timestamptz
    WHERE status IN ('running','incomplete','deferred') AND slot<${slot.toISOString()}::timestamptz`;
  const [existing] = await tx<PassRow[]>`SELECT * FROM debro_edgar.refresh_passes WHERE slot=${slot.toISOString()}::timestamptz`;
  if (existing?.status === 'complete' && !input.force) return { pass: existing, alreadyComplete: true, resumed: false };
  if (existing) {
    if (existing.status === 'complete') {
      // An explicit manual mode may re-open a completed slot. Scheduled runs
      // (no explicit mode) remain idempotent and return the completed pass.
      const progress = await tx<{ cik: string; state: string | null; attempted_at: Date | null }[]>`SELECT cik,state,attempted_at FROM debro_edgar.ingestion_progress`;
      const states = new Map(progress.map(row => [row.cik, { state: row.state, attemptedAt: row.attempted_at }]));
      const work = prioritizeRegistrants([...input.groups.keys()], states);
      const remaining = work.map(cik => ({ cik, attempts: 0 }));
      const summary: StoredSummary = { mode: input.requestedMode, requestedMode: input.requestedMode, registrants: { ...emptyCounts(), workSet: work.length, remaining: remaining.length }, assets: {}, reason: 'manual_refresh', invocations: 0, elapsedMs: 0, secCalls: 0 };
      const [reopened] = await tx<PassRow[]>`UPDATE debro_edgar.refresh_passes SET mode=${input.requestedMode},requested_mode=${input.requestedMode},status='running',reason='manual_refresh',work=${json(tx, work)},remaining=${json(tx, remaining)},summary=${json(tx, summary)},completed_at=NULL,updated_at=${at}::timestamptz WHERE slot=${existing.slot} RETURNING *`;
      return { pass: reopened, alreadyComplete: false, resumed: true };
    }
    // A changed catalog identity is revalidated in this pass even though the
    // work set is otherwise fixed; a genuinely new asset still waits.
    const reconciled = await reconcileIdentityWork(tx, existing, input.groups, at);
    // Retry attempts are per bounded invocation; persisted failure backoff is
    // still honored by processNextBatch before any registrant is attempted.
    const remaining = reconciled.remaining.map(entry => ({ ...entry, attempts: 0 }));
    const [resumed] = await tx<PassRow[]>`UPDATE debro_edgar.refresh_passes SET status='running',remaining=${json(tx, remaining)},updated_at=${at}::timestamptz WHERE slot=${reconciled.slot} RETURNING *`;
    return { pass: resumed, alreadyComplete: false, resumed: true };
  }
  let mode = input.requestedMode, reason: string | null = null;
  if (input.requestedMode === 'incremental') {
    const [lastFull] = await tx<{ slot: Date }[]>`SELECT slot FROM debro_edgar.refresh_passes WHERE mode='full' AND status='complete' AND slot<=${slot.toISOString()}::timestamptz ORDER BY slot DESC LIMIT 1`;
    if (!lastFull || new Date(lastFull.slot).getTime() <= slot.getTime() - FULL_REFRESH_INTERVAL_MS) { mode = 'full'; reason = 'weekly_catch_up'; }
  }
  const progress = await tx<{ cik: string; state: string | null; attempted_at: Date | null }[]>`SELECT cik,state,attempted_at FROM debro_edgar.ingestion_progress`;
  const states = new Map(progress.map(row => [row.cik, { state: row.state, attemptedAt: row.attempted_at }]));
  const work = prioritizeRegistrants([...input.groups.keys()], states);
  const remaining = work.map(cik => ({ cik, attempts: 0 }));
  const summary: StoredSummary = { mode, requestedMode: input.requestedMode, registrants: { ...emptyCounts(), workSet: work.length, remaining: remaining.length }, assets: {}, reason, invocations: 0, elapsedMs: 0, secCalls: 0 };
  const [pass] = await tx<PassRow[]>`INSERT INTO debro_edgar.refresh_passes (slot,mode,requested_mode,started_at,updated_at,status,reason,work,remaining,summary)
    VALUES (${slot.toISOString()}::timestamptz,${mode},${input.requestedMode},${at}::timestamptz,${at}::timestamptz,'running',${reason},${json(tx, work)},${json(tx, remaining)},${json(tx, summary)}) RETURNING *`;
  return { pass, alreadyComplete: false, resumed: false };
}

// A pass keeps its fixed work set, with one correction: when the catalog
// re-maps an asset from a registrant already in the pass to a different CIK,
// the new registrant joins the remaining work. New, unrelated assets do not.
async function reconcileIdentityWork(tx: postgres.TransactionSql, pass: PassRow, groups: Map<string, Security[]>, at: string): Promise<PassRow> {
  const current = new Map<string, string>();
  for (const [cik, securities] of groups) for (const security of securities) current.set(security.assetId, cik);
  const mappings = await tx<{ asset_id: string; cik: string | null }[]>`SELECT asset_id,cik FROM debro_edgar.security_mapping WHERE cik IS NOT NULL`;
  const work = new Set(pass.work), remaining = new Map(pass.remaining.map(entry => [entry.cik, entry]));
  let changed = false;
  for (const row of mappings) {
    if (!row.cik || !work.has(row.cik)) continue;
    const cik = current.get(row.asset_id);
    if (!cik || cik === row.cik) continue;
    if (!work.has(cik)) { work.add(cik); changed = true; }
    if (!remaining.has(cik)) { remaining.set(cik, { cik, attempts: 0 }); changed = true; }
  }
  if (!changed) return pass;
  const workList = [...work], remainingList = [...remaining.values()];
  const summary = storedSummary(pass);
  summary.registrants.workSet = workList.length;
  summary.registrants.remaining = remainingList.length;
  const [updated] = await tx<PassRow[]>`UPDATE debro_edgar.refresh_passes SET work=${json(tx, workList)},remaining=${json(tx, remainingList)},summary=${json(tx, summary)},updated_at=${at}::timestamptz WHERE slot=${pass.slot} RETURNING *`;
  return updated;
}

type BatchResult = { complete: boolean; retryBlockedOnly: boolean; stalled: boolean; nextRetry: string | null; processed: number; pass: PassRow };
async function processNextBatch(tx: postgres.TransactionSql, input: { client: PassContext['client']; pass: PassRow; groups: Map<string, Security[]>; registry: readonly RegistryRow[]; now: Date; limits: ReturnType<typeof freshnessConfig>; batchSize: number; maxAttempts: number; buildSnapshot?: BuildSnapshot }): Promise<BatchResult> {
  const [pass] = await tx<PassRow[]>`SELECT * FROM debro_edgar.refresh_passes WHERE slot=${input.pass.slot} FOR UPDATE`;
  if (!pass) throw Error('refresh_pass_missing');
  const summary = storedSummary(pass);
  if (pass.status === 'complete') return { complete: true, retryBlockedOnly: false, stalled: false, nextRetry: null, processed: 0, pass };
  const keep: Remaining[] = [], blocked: Remaining[] = [];
  let nextRetry: number | null = null;
  let processed = 0, skipped = 0;
  for (const entry of pass.remaining) {
    if (processed >= input.batchSize) { keep.push(entry); continue; }
    const group = input.groups.get(entry.cik);
    if (!group) { summary.registrants.skipped++; skipped++; continue; }
    const [progress] = await tx<{ state: string; reason: string | null; retry_after: Date | null }[]>`SELECT state,reason,retry_after FROM debro_edgar.ingestion_progress WHERE cik=${entry.cik}`;
    const retryAt = retryTime(progress?.retry_after);
    const backingOff = retryAt !== null && retryAt > input.now.getTime() && retryableProgress(progress?.state, progress?.reason);
    // Persisted failure backoff applies to the first attempt in a pass as well
    // as resumed entries. A display-TTL retry on a healthy entry does not.
    if (backingOff || entry.attempts >= input.maxAttempts) {
      keep.push(entry);
      if (backingOff) blocked.push(entry);
      if (retryAt !== null && retryAt > input.now.getTime() && (nextRetry === null || retryAt < nextRetry)) nextRetry = retryAt;
      continue;
    }
    const result: ProcessResult = await processRegistrant(tx, input.client, { id: entry.cik, group, registry: input.registry, mode: pass.mode, now: input.now, limits: input.limits, buildSnapshot: input.buildSnapshot, maxFactsAttempts: input.maxAttempts });
    processed++;
    summary.registrants.processed++;
    if (result.submissionsChecked) summary.registrants.checked++;
    if (result.outcome === 'updated') summary.registrants.updated++;
    else if (result.outcome === 'unchanged') summary.registrants.unchanged++;
    else if (result.outcome === 'failed') summary.registrants.failed++;
    if (result.outcome === 'failed' || result.outcome === 'pending') {
      // Unresolved work stays in the pass. Retry exhaustion is a deferred
      // registrant, never a successfully reconciled one.
      summary.registrants.deferred++;
      keep.push({ ...entry, attempts: entry.attempts + 1 });
      const retry = result.retryAt?.getTime() ?? null;
      if (retry !== null && (nextRetry === null || retry < nextRetry)) nextRetry = retry;
    }
  }
  summary.registrants.remaining = keep.length;
  const complete = keep.length === 0;
  const retryBlockedOnly = !complete && keep.length > 0 && blocked.length === keep.length;
  const stalled = !complete && processed === 0 && skipped === 0;
  const nextReason = complete ? (pass.reason === 'weekly_catch_up' ? 'weekly_catch_up' : null) : pass.reason;
  const [updated] = await tx<PassRow[]>`UPDATE debro_edgar.refresh_passes SET remaining=${json(tx, keep)},summary=${json(tx, summary)},status=${complete ? 'complete' : 'running'},reason=${nextReason},updated_at=${input.now.toISOString()}::timestamptz,completed_at=${complete ? input.now.toISOString() : null}::timestamptz WHERE slot=${pass.slot} RETURNING *`;
  return { complete, retryBlockedOnly, stalled, nextRetry: nextRetry === null ? null : new Date(nextRetry).toISOString(), processed, pass: updated };
}

// Classify persisted retry state for a set of registrants: a failure backoff
// (not a display TTL) blocks only retryable checkpoints.
async function retryState(tx: postgres.TransactionSql, ciks: readonly string[], now: Date): Promise<{ blocked: Set<string>; nextRetry: string | null; unresolved: number }> {
  const ids = [...new Set(ciks)];
  if (!ids.length) return { blocked: new Set(), nextRetry: null, unresolved: 0 };
  const rows = await tx<{ cik: string; state: string | null; reason: string | null; retry_after: Date | null }[]>`SELECT cik,state,reason,retry_after FROM debro_edgar.ingestion_progress WHERE cik IN ${tx(ids)}`;
  const blocked = new Set<string>();
  let unresolved = 0, next: number | null = null;
  for (const row of rows) {
    const retryable = retryableProgress(row.state, row.reason);
    if (retryable) unresolved++;
    const retry = retryTime(row.retry_after);
    if (retryable && retry !== null && retry > now.getTime()) { blocked.add(row.cik); if (next === null || retry < next) next = retry; }
  }
  return { blocked, nextRetry: next === null ? null : new Date(next).toISOString(), unresolved };
}

// Classify the remaining work after a bounded invocation stops.
async function pendingRetry(tx: postgres.TransactionSql, pass: PassRow, now: Date): Promise<{ blockedOnly: boolean; nextRetry: string | null; unresolved: number }> {
  if (!pass.remaining.length) return { blockedOnly: false, nextRetry: null, unresolved: 0 };
  const result = await retryState(tx, pass.remaining.map(entry => entry.cik), now);
  return { blockedOnly: result.blocked.size === new Set(pass.remaining.map(entry => entry.cik)).size, nextRetry: result.nextRetry, unresolved: result.unresolved };
}

export async function runRefreshPass(context: PassContext, request: RefreshRequest): Promise<RefreshSummary> {
  const started = Date.now();
  const batchSize = request.batchSize ?? defaults.batchSize;
  const maxDurationMs = request.maxDurationMs ?? defaults.maxDurationMs;
  if (request.maxRegistrants !== undefined && (!Number.isInteger(request.maxRegistrants) || request.maxRegistrants < 1 || request.maxRegistrants > 500)) throw Error('Invalid max registrants');
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10) throw Error('Invalid batch size');
  if (request.maxBatches !== undefined && (!Number.isInteger(request.maxBatches) || request.maxBatches < 1 || request.maxBatches > 500)) throw Error('Invalid max batches');
  if (!Number.isInteger(maxDurationMs) || maxDurationMs < 1000 || maxDurationMs > 3600000) throw Error('Invalid max duration');
  if (!request.assets?.length && request.mode === undefined) {
    // A repeated scheduled job for an already completed slot must not spend an
    // SEC call. An explicit manual mode intentionally re-opens the slot below.
    const cached = await context.runBatch(tx => tx<PassRow[]>`SELECT * FROM debro_edgar.refresh_passes p WHERE p.slot=${latestRefreshSlot(request.now).slot.toISOString()}::timestamptz AND p.status='complete'
      AND NOT EXISTS (SELECT 1 FROM debro_edgar.refresh_passes active WHERE active.status IN ('running','incomplete','deferred')) LIMIT 1`);
    if (cached[0]) return publicSummary(cached[0], storedSummary(cached[0]), { alreadyComplete: true, secCalls: 0, elapsedMs: Date.now() - started });
  }
  const registry = await context.client.registry();
  if (!registry.ok) return { status: 'registry_unavailable', mode: request.mode ?? latestRefreshSlot(request.now).mode, requestedMode: request.mode ?? latestRefreshSlot(request.now).mode, slot: null, reason: registry.error, nextSafeRun: null, resumed: false, alreadyComplete: false, registrants: emptyCounts(), assets: {}, secCalls: context.secCalls(), elapsedMs: Date.now() - started };
  const groups = groupByRegistrant(request.securities, registry.data);
  const limits = freshnessConfig(request.env);
  const now = request.now;

  if (request.assets?.length) {
    const missing = request.assets.filter(id => !request.securities.some(security => security.assetId === id));
    if (missing.length) throw Error('Unknown catalog asset');
    const selected = new Set(request.assets);
    const targeted = new Map([...groups].filter(([, securities]) => securities.some(security => selected.has(security.assetId))));
    // Without an explicit bound, one invocation covers the selected work set;
    // wall-clock and provider pacing still bound it.
    const maxRegistrants = request.maxRegistrants ?? Math.max(1, targeted.size);
    const maxBatches = request.maxBatches ?? Math.max(1, Math.ceil(maxRegistrants / batchSize));
    const mode = request.mode ?? 'full';
    const queue = prioritizeRegistrants([...targeted.keys()], new Map());
    const counts = emptyCounts();
    counts.workSet = queue.length;
    let batches = 0, diagnostics = false, nextRetry: number | null = null;
    while (queue.length && batches < maxBatches && counts.processed < maxRegistrants && Date.now() - started < maxDurationMs) {
      const readiness = await providerReadiness(context.control);
      if (!readiness.ready) return { status: 'deferred', mode, requestedMode: mode, slot: null, reason: 'provider_cooldown', nextSafeRun: readiness.nextSafeRun, resumed: false, alreadyComplete: false, registrants: { ...counts, remaining: queue.length }, assets: {}, secCalls: context.secCalls(), elapsedMs: Date.now() - started };
      const capacity = Math.min(batchSize, maxRegistrants - counts.processed);
      const retry = await context.runBatch(tx => retryState(tx, queue, now));
      if (retry.nextRetry) { const time = Date.parse(retry.nextRetry); if (Number.isFinite(time) && (nextRetry === null || time < nextRetry)) nextRetry = time; }
      const batch = queue.filter(id => !retry.blocked.has(id)).slice(0, capacity);
      if (!batch.length) break;
      const selectedBatch = new Set(batch);
      queue.splice(0, queue.length, ...queue.filter(id => !selectedBatch.has(id)));
      await context.runBatch(async tx => {
        if (!diagnostics) {
          for (const security of request.securities.filter(item => selected.has(item.assetId))) {
            const grouped = [...targeted.values()].some(list => list.some(item => item.assetId === security.assetId));
            if (!grouped) { const asset = verifiedAssets.find(a => a.assetId === security.assetId)!; await writeMapping(tx, asset, resolve(security, registry.data), now.toISOString()); counts.skipped++; }
          }
          diagnostics = true;
        }
        for (const id of batch) {
          const result = await processRegistrant(tx, context.client, { id, group: targeted.get(id)!, registry: registry.data, mode, now, limits, buildSnapshot: request.buildSnapshot, maxFactsAttempts: request.maxAttemptsPerRegistrant ?? defaults.maxAttemptsPerRegistrant });
          counts.processed++;
          if (result.submissionsChecked) counts.checked++;
          if (result.outcome === 'updated') counts.updated++;
          else if (result.outcome === 'unchanged') counts.unchanged++;
          else if (result.outcome === 'failed') counts.failed++;
          else if (result.outcome === 'pending') counts.deferred++;
          if (result.retryAt) { const time = result.retryAt.getTime(); if (nextRetry === null || time < nextRetry) nextRetry = time; }
        }
      });
      batches++;
    }
    counts.remaining = queue.length;
    let blockedOnly = false;
    if (queue.length) {
      const remaining = await context.runBatch(tx => retryState(tx, queue, now));
      blockedOnly = remaining.blocked.size > 0 && remaining.blocked.size === new Set(queue).size;
      if (remaining.nextRetry) { const time = Date.parse(remaining.nextRetry); if (Number.isFinite(time) && (nextRetry === null || time < nextRetry)) nextRetry = time; }
    }
    const nextSafeRun = nextRetry === null ? null : new Date(nextRetry).toISOString();
    const unfinished = queue.length > 0 || counts.failed > 0 || counts.deferred > 0;
    const status = blockedOnly ? 'deferred' : unfinished ? 'incomplete' : 'complete';
    const reason = blockedOnly ? 'retry_backoff' : queue.length ? 'budget_exhausted' : counts.failed || counts.deferred ? 'registrant_retry' : null;
    return { status, mode, requestedMode: mode, slot: null, reason, nextSafeRun, resumed: false, alreadyComplete: false, registrants: counts, assets: {}, secCalls: context.secCalls(), elapsedMs: Date.now() - started };
  }

  const requestedMode = request.mode ?? latestRefreshSlot(now).mode;
  const maxRegistrants = request.maxRegistrants ?? Math.max(1, groups.size);
  const maxBatches = request.maxBatches ?? Math.max(1, Math.ceil(maxRegistrants / batchSize));
  const ensured = await context.runBatch(tx => ensurePass(tx, { requestedMode, now, groups, force: request.mode !== undefined }));
  if (ensured.alreadyComplete) {
    const summary = storedSummary(ensured.pass);
    return publicSummary(ensured.pass, summary, { alreadyComplete: true, secCalls: context.secCalls(), elapsedMs: Date.now() - started });
  }
  // Identity diagnostics are shared with the manual batch path and cover every
  // catalog security, including ones that no longer belong to a registrant group.
  await context.runBatch(tx => preflightCatalogIdentity(tx, request.securities, registry.data, now.toISOString()));
  let current = ensured.pass;
  let batches = 0, processed = 0, stop: 'complete' | 'incomplete' | 'deferred' = 'incomplete', reason: string | null = null, nextSafeRun: string | null = null;
  while (batches < maxBatches && processed < maxRegistrants && Date.now() - started < maxDurationMs) {
    const readiness = await providerReadiness(context.control);
    if (!readiness.ready) { stop = 'deferred'; reason = 'provider_cooldown'; nextSafeRun = readiness.nextSafeRun; break; }
    const result = await context.runBatch(tx => processNextBatch(tx, { client: context.client, pass: current, groups, registry: registry.data, now, limits, batchSize: Math.min(batchSize, maxRegistrants - processed), maxAttempts: request.maxAttemptsPerRegistrant ?? defaults.maxAttemptsPerRegistrant, buildSnapshot: request.buildSnapshot }));
    batches++;
    processed += result.processed;
    current = result.pass;
    if (result.complete) { stop = 'complete'; reason = current.reason; break; }
    if (result.retryBlockedOnly) { stop = 'deferred'; reason = 'retry_backoff'; nextSafeRun = result.nextRetry; break; }
    if (result.stalled) { stop = result.nextRetry ? 'deferred' : 'incomplete'; reason = result.nextRetry ? 'retry_backoff' : 'registrant_retry'; nextSafeRun = result.nextRetry; break; }
  }
  if (stop !== 'complete') {
    if (stop === 'incomplete' && current.remaining.length) {
      const readiness = await providerReadiness(context.control);
      if (!readiness.ready) { stop = 'deferred'; reason = 'provider_cooldown'; nextSafeRun = readiness.nextSafeRun; }
      else {
        const pending = await context.runBatch(tx => pendingRetry(tx, current, now));
        if (pending.blockedOnly) { stop = 'deferred'; reason = 'retry_backoff'; nextSafeRun = pending.nextRetry; }
        else if (pending.unresolved === current.remaining.length && reason === null) reason = 'registrant_retry';
      }
    }
    const summary = storedSummary(current);
    const status = stop === 'deferred' ? 'deferred' : 'incomplete';
    const finalReason = reason ?? 'budget_exhausted';
    const [updated] = await context.runBatch(tx => tx<PassRow[]>`UPDATE debro_edgar.refresh_passes SET status=${status},reason=${finalReason},summary=${json(tx, summary)},updated_at=${now.toISOString()}::timestamptz WHERE slot=${current.slot} RETURNING *`);
    current = updated;
  }
  // Asset coverage and invocation accounting are persisted once per invocation.
  const coverage = await context.runBatch(async tx => {
    const rows = await coverageFor(tx, request.securities);
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.state] = (counts[row.state] ?? 0) + 1;
    const [pass] = await tx<PassRow[]>`SELECT * FROM debro_edgar.refresh_passes WHERE slot=${current.slot} FOR UPDATE`;
    const summary = storedSummary(pass);
    summary.assets = counts;
    summary.invocations++;
    summary.elapsedMs += Date.now() - started;
    summary.secCalls += context.secCalls();
    const [saved] = await tx<PassRow[]>`UPDATE debro_edgar.refresh_passes SET summary=${json(tx, summary)},updated_at=${now.toISOString()}::timestamptz WHERE slot=${pass.slot} RETURNING *`;
    return saved;
  });
  const summary = storedSummary(coverage);
  return publicSummary(coverage, summary, { resumed: ensured.resumed, nextSafeRun, secCalls: context.secCalls(), elapsedMs: Date.now() - started });
}
