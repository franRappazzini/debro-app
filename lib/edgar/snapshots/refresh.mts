import type postgres from 'postgres';
import { verifiedAssets } from '../../market-data/verified-assets.mts';
import { resolve, type Security } from '../identity.mts';
import type { RegistryRow } from '../schema.mts';
import type { PassContext } from './coordinator.mts';
import { freshnessConfig } from './read.mts';
import { coverageFor } from './ingest.mts';
import { groupByRegistrant, processRegistrant, type BuildSnapshot, type ProcessResult } from './process.mts';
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

const defaults = { maxRegistrants: 30, batchSize: 3, maxBatches: 10, maxDurationMs: 10 * 60 * 1000, maxAttemptsPerRegistrant: 3 };
const emptyCounts = (): RegistrantCounts => ({ workSet: 0, processed: 0, checked: 0, updated: 0, unchanged: 0, failed: 0, skipped: 0, deferred: 0, remaining: 0 });
const json = (sql: postgres.Sql | postgres.TransactionSql, value: unknown) => sql.json(JSON.parse(JSON.stringify(value)));
const retryTime = (value: Date | string | null | undefined) => value == null ? null : new Date(value).getTime();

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

async function ensurePass(tx: postgres.TransactionSql, input: { requestedMode: RefreshMode; now: Date; groupIds: string[] }): Promise<{ pass: PassRow; alreadyComplete: boolean; resumed: boolean }> {
  const at = input.now.toISOString(), slot = latestRefreshSlot(input.now).slot;
  const [active] = await tx<PassRow[]>`SELECT * FROM debro_edgar.refresh_passes WHERE status IN ('running','incomplete','deferred') ORDER BY slot DESC LIMIT 1`;
  if (active && new Date(active.slot).getTime() >= slot.getTime() - FULL_REFRESH_INTERVAL_MS) {
    const [resumed] = await tx<PassRow[]>`UPDATE debro_edgar.refresh_passes SET status='running',updated_at=${at}::timestamptz WHERE slot=${active.slot} RETURNING *`;
    return { pass: resumed, alreadyComplete: false, resumed: true };
  }
  if (active) await tx`UPDATE debro_edgar.refresh_passes SET status='incomplete',reason='superseded',updated_at=${at}::timestamptz WHERE slot=${active.slot}`;
  const [existing] = await tx<PassRow[]>`SELECT * FROM debro_edgar.refresh_passes WHERE slot=${slot.toISOString()}::timestamptz`;
  if (existing?.status === 'complete') return { pass: existing, alreadyComplete: true, resumed: false };
  if (existing) {
    const [resumed] = await tx<PassRow[]>`UPDATE debro_edgar.refresh_passes SET status='running',updated_at=${at}::timestamptz WHERE slot=${existing.slot} RETURNING *`;
    return { pass: resumed, alreadyComplete: false, resumed: true };
  }
  let mode = input.requestedMode, reason: string | null = null;
  if (input.requestedMode === 'incremental') {
    const [lastFull] = await tx<{ slot: Date }[]>`SELECT slot FROM debro_edgar.refresh_passes WHERE mode='full' AND status='complete' ORDER BY slot DESC LIMIT 1`;
    if (!lastFull || new Date(lastFull.slot).getTime() < slot.getTime() - FULL_REFRESH_INTERVAL_MS) { mode = 'full'; reason = 'weekly_catch_up'; }
  }
  const progress = await tx<{ cik: string; state: string | null; attempted_at: Date | null }[]>`SELECT cik,state,attempted_at FROM debro_edgar.ingestion_progress`;
  const states = new Map(progress.map(row => [row.cik, { state: row.state, attemptedAt: row.attempted_at }]));
  const work = prioritizeRegistrants(input.groupIds, states);
  const remaining = work.map(cik => ({ cik, attempts: 0 }));
  const summary: StoredSummary = { mode, requestedMode: input.requestedMode, registrants: { ...emptyCounts(), workSet: work.length, remaining: remaining.length }, assets: {}, reason, invocations: 0, elapsedMs: 0, secCalls: 0 };
  const [pass] = await tx<PassRow[]>`INSERT INTO debro_edgar.refresh_passes (slot,mode,requested_mode,started_at,updated_at,status,reason,work,remaining,summary)
    VALUES (${slot.toISOString()}::timestamptz,${mode},${input.requestedMode},${at}::timestamptz,${at}::timestamptz,'running',${reason},${json(tx, work)},${json(tx, remaining)},${json(tx, summary)}) RETURNING *`;
  return { pass, alreadyComplete: false, resumed: false };
}

type BatchResult = { complete: boolean; retryBlockedOnly: boolean; nextRetry: string | null; processed: number; pass: PassRow };
async function processNextBatch(tx: postgres.TransactionSql, input: { client: PassContext['client']; pass: PassRow; groups: Map<string, Security[]>; registry: readonly RegistryRow[]; now: Date; limits: ReturnType<typeof freshnessConfig>; batchSize: number; maxAttempts: number; buildSnapshot?: BuildSnapshot }): Promise<BatchResult> {
  const [pass] = await tx<PassRow[]>`SELECT * FROM debro_edgar.refresh_passes WHERE slot=${input.pass.slot} FOR UPDATE`;
  if (!pass) throw Error('refresh_pass_missing');
  const summary = storedSummary(pass);
  if (pass.status === 'complete') return { complete: true, retryBlockedOnly: false, nextRetry: null, processed: 0, pass };
  const keep: Remaining[] = [];
  const blocked: Remaining[] = [];
  let nextRetry: number | null = null;
  let processed = 0;
  for (const entry of pass.remaining) {
    if (processed >= input.batchSize) { keep.push(entry); continue; }
    const group = input.groups.get(entry.cik);
    if (!group) { summary.registrants.skipped++; continue; }
    const [progress] = await tx<{ state: string; retry_after: Date | null }[]>`SELECT state,retry_after FROM debro_edgar.ingestion_progress WHERE cik=${entry.cik}`;
    const retryAt = retryTime(progress?.retry_after);
    if (entry.attempts > 0 && retryAt !== null && retryAt > input.now.getTime() && (progress?.state === 'failed' || progress?.state === 'partial')) {
      keep.push(entry); blocked.push(entry);
      if (nextRetry === null || retryAt < nextRetry) nextRetry = retryAt;
      continue;
    }
    const result: ProcessResult = await processRegistrant(tx, input.client, { id: entry.cik, group, registry: input.registry, mode: pass.mode, now: input.now, limits: input.limits, buildSnapshot: input.buildSnapshot, maxFactsAttempts: input.maxAttempts });
    processed++;
    summary.registrants.processed++;
    if (result.submissionsChecked) summary.registrants.checked++;
    if (result.outcome === 'updated') summary.registrants.updated++;
    else if (result.outcome === 'unchanged') summary.registrants.unchanged++;
    else if (result.outcome === 'failed') summary.registrants.failed++;
    if ((result.outcome === 'failed' || result.outcome === 'pending') && entry.attempts + 1 < input.maxAttempts) keep.push({ ...entry, attempts: entry.attempts + 1 });
    else if (result.outcome === 'failed' || result.outcome === 'pending') summary.registrants.deferred++;
  }
  summary.registrants.remaining = keep.length;
  const complete = keep.length === 0;
  const retryBlockedOnly = !complete && keep.length === blocked.length;
  const nextReason = complete ? (pass.reason === 'weekly_catch_up' ? 'weekly_catch_up' : null) : pass.reason;
  const [updated] = await tx<PassRow[]>`UPDATE debro_edgar.refresh_passes SET remaining=${json(tx, keep)},summary=${json(tx, summary)},status=${complete ? 'complete' : 'running'},reason=${nextReason},updated_at=${input.now.toISOString()}::timestamptz,completed_at=${complete ? input.now.toISOString() : null}::timestamptz WHERE slot=${pass.slot} RETURNING *`;
  return { complete, retryBlockedOnly, nextRetry: nextRetry === null ? null : new Date(nextRetry).toISOString(), processed, pass: updated };
}

export async function runRefreshPass(context: PassContext, request: RefreshRequest): Promise<RefreshSummary> {
  const started = Date.now();
  const maxRegistrants = request.maxRegistrants ?? defaults.maxRegistrants;
  const batchSize = request.batchSize ?? defaults.batchSize;
  const maxBatches = request.maxBatches ?? defaults.maxBatches;
  const maxDurationMs = request.maxDurationMs ?? defaults.maxDurationMs;
  if (!Number.isInteger(maxRegistrants) || maxRegistrants < 1 || maxRegistrants > 500) throw Error('Invalid max registrants');
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10) throw Error('Invalid batch size');
  if (!Number.isInteger(maxBatches) || maxBatches < 1 || maxBatches > 500) throw Error('Invalid max batches');
  if (!request.assets?.length) {
    // A repeated job for an already completed slot must not spend an SEC call.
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
    const mode = request.mode ?? 'full';
    const queue = prioritizeRegistrants([...targeted.keys()], new Map());
    const counts = emptyCounts();
    counts.workSet = queue.length;
    let batches = 0, diagnostics = false;
    while (queue.length && batches < maxBatches && counts.processed < maxRegistrants && Date.now() - started < maxDurationMs) {
      const readiness = await providerReadiness(context.control);
      if (!readiness.ready) return { status: 'deferred', mode, requestedMode: mode, slot: null, reason: 'provider_cooldown', nextSafeRun: readiness.nextSafeRun, resumed: false, alreadyComplete: false, registrants: { ...counts, remaining: queue.length }, assets: {}, secCalls: context.secCalls(), elapsedMs: Date.now() - started };
      const batch = queue.splice(0, batchSize);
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
        }
      });
      batches++;
    }
    counts.remaining = queue.length;
    const unfinished = queue.length > 0 || counts.failed > 0 || counts.deferred > 0;
    return { status: unfinished ? 'incomplete' : 'complete', mode, requestedMode: mode, slot: null, reason: queue.length ? 'budget_exhausted' : counts.failed || counts.deferred ? 'registrant_retry' : null, nextSafeRun: null, resumed: false, alreadyComplete: false, registrants: counts, assets: {}, secCalls: context.secCalls(), elapsedMs: Date.now() - started };
  }

  const requestedMode = request.mode ?? latestRefreshSlot(now).mode;
  const ensured = await context.runBatch(tx => ensurePass(tx, { requestedMode, now, groupIds: [...groups.keys()] }));
  if (ensured.alreadyComplete) {
    const summary = storedSummary(ensured.pass);
    return publicSummary(ensured.pass, summary, { alreadyComplete: true, secCalls: context.secCalls(), elapsedMs: Date.now() - started });
  }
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
  }
  if (stop !== 'complete') {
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
