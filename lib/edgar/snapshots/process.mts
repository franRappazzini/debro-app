import type postgres from 'postgres';
import { verifiedAssets } from '../../market-data/verified-assets.mts';
import { resolve, hasUnresolvedSecurityIdentity, type Mapping, type Security } from '../identity.mts';
import type { CompanyFacts, RegistryRow } from '../schema.mts';
import type { createEdgarClient } from '../client.mts';
import { buildFundamentals, fundamentalsVersion } from '../fundamentals/engine.mts';
import { metrics } from '../normalization/registry.mts';
import { compactFundamentals } from './compact.mts';
import { hasMode, type Mode } from './view.mts';
import { filingList, type Filing } from './filings.mts';
import { writeMapping, writeFilings, writeFundamentals, markFailure, writeProgress, clearFailure } from './write.mts';
import type { Freshness } from './read.mts';
import { filingEvidence, laggingFilings } from './selection.mts';
export type ProcessMode = 'full' | 'incremental' | 'manual';
export type ProcessOutcome = 'updated' | 'unchanged' | 'failed' | 'pending';
export type ProcessResult = {
  outcome: ProcessOutcome;
  reason: string | null;
  retryAt: Date | null;
  submissionsChecked: boolean;
  factsFetched: boolean;
  factsUpdated: boolean;
  supported: boolean;
};
export type BuildSnapshot = (mapping: Mapping, facts: CompanyFacts, submissions: Parameters<typeof filingList>[0], asOf: string, at: string) => ReturnType<typeof compactFundamentals>;
export type ProcessOptions = {
  id: string;
  group: Security[];
  registry: readonly RegistryRow[];
  mode: ProcessMode;
  now: Date;
  limits: Freshness;
  buildSnapshot?: BuildSnapshot;
  maxFactsAttempts?: number;
};

const transientRetryMs = 10 * 60 * 1000;
const identityRetryMs = 24 * 60 * 60 * 1000;
const lagRetryMs = 6 * 60 * 60 * 1000;
const exhaustedLagRetryMs = 24 * 60 * 60 * 1000;
const defaultMaxFactsAttempts = 3;
// These diagnostics mean the source cannot currently support a snapshot; they
// are terminal for a pass and must not be retried like a transient failure.
export const terminalFactReasons = new Set(['unsupported_taxonomy', 'no_supported_facts', 'unsupported_unit', 'conflicting_observations', 'unsupported_period_or_form']);

// The durable evidence value is methodology-scoped: a methodology change must
// re-attempt facts even when the filing list is unchanged.
export function factsEvidence(filings: readonly Filing[]): string {
  return `${fundamentalsVersion}:${filingEvidence(filings)}`;
}
function evidenceFilings(value: string | null): string | null {
  if (!value) return null;
  const separator = value.indexOf(':');
  return separator < 0 ? value : value.slice(separator + 1);
}

export function groupByRegistrant(securities: readonly Security[], registry: readonly RegistryRow[]): Map<string, Security[]> {
  const groups = new Map<string, Security[]>();
  for (const security of securities) {
    const asset = verifiedAssets.find(a => a.assetId === security.assetId);
    if (!asset) continue;
    if (hasUnresolvedSecurityIdentity(asset) || hasUnresolvedSecurityIdentity(security)) continue;
    const candidate = resolve(security, registry);
    if (!candidate.candidateCik || !security.exchange) continue;
    const group = groups.get(candidate.candidateCik) ?? [];
    group.push(security);
    groups.set(candidate.candidateCik, group);
  }
  return groups;
}

// Shared catalog identity preflight for both the manual batch and scheduled
// pass paths. Changed registrants and genuine ambiguity are persisted, an
// unresolved security fails closed, and a transient no-match keeps an unchanged
// verified mapping instead of erasing it.
export async function preflightCatalogIdentity(tx: postgres.TransactionSql, securities: readonly Security[], registry: readonly RegistryRow[], at: string): Promise<void> {
  const stored = new Map((await tx<{ asset_id: string; status: string; cik: string | null; security: { mint?: string; underlyingSymbol?: string; underlyingIsin?: string; classification?: string } }[]>`SELECT asset_id,status,cik,security FROM debro_edgar.security_mapping`).map(row => [row.asset_id, row]));
  for (const security of securities) {
    const asset = verifiedAssets.find(a => a.assetId === security.assetId); if (!asset) continue;
    const candidate = resolve(security, registry), previous = stored.get(asset.assetId);
    if (hasUnresolvedSecurityIdentity(asset) || hasUnresolvedSecurityIdentity(security)) { await writeMapping(tx, asset, { security, status: 'unavailable', reason: 'Security identity requires corporate-action verification', eligible: false }, at); continue; }
    if (candidate.candidateCik && security.exchange) {
      // A changed registrant must not keep serving the previous issuer's data.
      if (previous?.cik && previous.cik !== candidate.candidateCik) await writeMapping(tx, asset, candidate, at);
    } else if (candidate.status === 'unsupported' || candidate.status === 'unmapped' || candidate.status === 'ambiguous') {
      // A transient registry gap (no match) must not erase a verified mapping for an
      // unchanged security. Genuine ambiguity stays fail-closed (multiple registrants).
      const sameIdentity = !!previous && previous.status === 'verified' && previous.security.mint === asset.mint && previous.security.underlyingSymbol === asset.underlyingSymbol && previous.security.underlyingIsin === asset.underlyingIsin && previous.security.classification === asset.classification;
      if (!(sameIdentity && candidate.status === 'unmapped')) await writeMapping(tx, asset, candidate, at);
    }
  }
}

function unavailableReason(facts: CompanyFacts, data: ReturnType<typeof compactFundamentals> | null) {
  const gaap = facts.facts['us-gaap'];
  if (!gaap || !Object.keys(gaap).length) return facts.facts['ifrs-full'] ? 'unsupported_taxonomy' : 'no_supported_facts';
  const definitions = Object.values(metrics).filter(def => def.tags.some(tag => !!gaap[tag]));
  if (!definitions.length) return 'no_supported_facts';
  if (!definitions.some(def => def.tags.some(tag => (gaap[tag]?.units[def.unit]?.length ?? 0) > 0))) return 'unsupported_unit';
  if (data?.nodes.some(node => node.status === 'conflicted' || node.status === 'noncomparable')) return 'conflicting_observations';
  return 'unsupported_period_or_form';
}

async function retainMapping(tx: postgres.TransactionSql, assetId: string, id: string, mapping: Mapping): Promise<Mapping> {
  const asset = verifiedAssets.find(a => a.assetId === assetId)!;
  const [previous] = await tx<{ cik: string; eligible: boolean; security: { mint?: string; underlyingSymbol?: string; underlyingIsin?: string; classification?: string }; evidence: { profile?: Mapping['profile'] } }[]>`SELECT cik,eligible,security,evidence FROM debro_edgar.security_mapping WHERE asset_id=${asset.assetId}`;
  if (previous?.eligible && previous.cik === id && previous.security.mint === asset.mint && previous.security.underlyingSymbol === asset.underlyingSymbol && previous.security.underlyingIsin === asset.underlyingIsin && previous.security.classification === asset.classification) return { ...mapping, eligible: true, profile: previous.evidence.profile, reason: 'Verified identity; retained prior taxonomy evidence' };
  // A separately verified security may share an already evidenced registrant;
  // this shares issuer-level data only, not share-class comparability.
  const [peer] = await tx<{ eligible: boolean }[]>`SELECT eligible FROM debro_edgar.security_mapping WHERE cik=${id} AND asset_id<>${asset.assetId} AND status='verified' AND eligible=true LIMIT 1`;
  return peer && asset.classification === 'stock' ? { ...mapping, eligible: true, reason: 'Verified security; retained shared registrant taxonomy evidence' } : mapping;
}

async function recordEvidence(tx: postgres.TransactionSql, id: string, evidence: string | null, attempts: number) {
  await tx`INSERT INTO debro_edgar.ingestion_progress (cik,state,facts_evidence,facts_attempts) VALUES (${id},'pending',${evidence},${attempts})
    ON CONFLICT (cik) DO UPDATE SET facts_evidence=EXCLUDED.facts_evidence,facts_attempts=EXCLUDED.facts_attempts`;
}

// One registrant through the single controlled ingestion path. The caller owns
// the surrounding transaction, so a batch commit persists its progress.
export async function processRegistrant(tx: postgres.TransactionSql, client: ReturnType<typeof createEdgarClient>, options: ProcessOptions): Promise<ProcessResult> {
  const { id, group, registry, mode, now, limits, buildSnapshot } = options;
  const nowMs = now.getTime(), at = now.toISOString(), asOf = at.slice(0, 10);
  const maxFactsAttempts = options.maxFactsAttempts ?? defaultMaxFactsAttempts;
  const [progress] = await tx<{ state: string; reason: string | null; retry_after: Date | null; attempted_at: Date | null; facts_evidence: string | null; facts_attempts: number }[]>`SELECT state,reason,retry_after,attempted_at,facts_evidence,facts_attempts FROM debro_edgar.ingestion_progress WHERE cik=${id}`;

  const result = await client.submissions(id);
  if (!result.ok) {
    await tx`INSERT INTO debro_edgar.issuer_snapshots (cik,methodology_version,issuer) VALUES (${id},${fundamentalsVersion},${tx.json({ cik: id })}) ON CONFLICT DO NOTHING`;
    await tx`UPDATE debro_edgar.issuer_snapshots SET filings_attempted_at=${at}::timestamptz,filings_error=${result.error} WHERE cik=${id} AND methodology_version=${fundamentalsVersion}`;
    const retryAt = new Date(nowMs + transientRetryMs);
    await writeProgress(tx, id, 'failed', result.error, at, retryAt.toISOString());
    return { outcome: 'failed', reason: result.error, retryAt, submissionsChecked: false, factsFetched: false, factsUpdated: false, supported: false };
  }

  const initial = group.map(security => resolve(security, registry, result.data));
  for (let i = 0; i < initial.length; i++) if (initial[i].status !== 'verified') { const asset = verifiedAssets.find(a => a.assetId === group[i].assetId)!; await writeMapping(tx, asset, initial[i], at); }
  const verified = initial.find(mapping => mapping.status === 'verified');
  if (!verified) {
    const retryAt = new Date(nowMs + identityRetryMs);
    await writeProgress(tx, id, 'failed', 'identity_mismatch', at, retryAt.toISOString());
    return { outcome: 'failed', reason: 'identity_mismatch', retryAt, submissionsChecked: true, factsFetched: false, factsUpdated: false, supported: false };
  }

  const filings = filingList(result.data);
  const [old] = await tx<{ filings: unknown; fundamentals: unknown; fundamentals_checked_at: Date | null; fundamentals_error: string | null }[]>`SELECT filings,fundamentals,fundamentals_checked_at,fundamentals_error FROM debro_edgar.issuer_snapshots WHERE cik=${id} AND methodology_version=${fundamentalsVersion}`;
  const evidence = factsEvidence(filings);
  const previousEvidence = progress?.facts_evidence ?? null;
  const changed = previousEvidence !== evidence;
  const pendingFacts = old?.fundamentals_error != null;
  // A missing snapshot row or a completed checkpoint with no payload is always
  // rebuilt, even when durable evidence still matches.
  const missingSnapshot = !old || (old.fundamentals == null && progress?.state === 'complete' && !terminalFactReasons.has(progress?.reason ?? ''));
  const factsDue = mode === 'full' || changed || pendingFacts || missingSnapshot;

  await writeFilings(tx, verified, filings, at);
  const factsResult = factsDue ? await client.companyFacts(id) : null;
  if (factsResult && !factsResult.ok) {
    for (let i = 0; i < group.length; i++) if (initial[i].status === 'verified') { const asset = verifiedAssets.find(a => a.assetId === group[i].assetId)!; await writeMapping(tx, asset, await retainMapping(tx, group[i].assetId, id, initial[i]), at); }
    await markFailure(tx, verified, 'fundamentals', factsResult.error, at);
    await recordEvidence(tx, id, previousEvidence, (progress?.facts_attempts ?? 0) + 1);
    const retryAt = new Date(nowMs + transientRetryMs);
    await writeProgress(tx, id, 'partial', factsResult.error, at, retryAt.toISOString());
    return { outcome: 'failed', reason: factsResult.error, retryAt, submissionsChecked: true, factsFetched: true, factsUpdated: false, supported: false };
  }

  let wrote = false, invalidSnapshot = false, unavailable = 'no_supported_facts';
  const attempts = (progress?.facts_attempts ?? 0) + 1;
  // SEC's facts index can lag a saved filing. Never advance the durable evidence
  // in that case: the filing stays pending for a later attempt, even after the
  // bounded retry count is exhausted. Last-good fundamentals are left untouched
  // and the attempt is recorded so readers see honest staleness.
  if (factsResult?.ok) {
    const lagging = laggingFilings(factsResult.data, filings, evidenceFilings(previousEvidence));
    if (lagging.length) {
      for (let i = 0; i < group.length; i++) if (initial[i].status === 'verified') { const asset = verifiedAssets.find(a => a.assetId === group[i].assetId)!; await writeMapping(tx, asset, await retainMapping(tx, group[i].assetId, id, initial[i]), at); }
      await markFailure(tx, verified, 'fundamentals', 'facts_index_lag', at);
      await recordEvidence(tx, id, previousEvidence, attempts);
      const retryAt = new Date(nowMs + (attempts < maxFactsAttempts ? lagRetryMs : exhaustedLagRetryMs));
      await writeProgress(tx, id, 'partial', 'facts_index_lag', at, retryAt.toISOString());
      return { outcome: 'pending', reason: 'facts_index_lag', retryAt, submissionsChecked: true, factsFetched: true, factsUpdated: false, supported: false };
    }
  }
  for (let i = 0; i < group.length; i++) {
    if (initial[i].status !== 'verified') continue;
    const asset = verifiedAssets.find(a => a.assetId === group[i].assetId)!;
    let mapping: Mapping;
    if (factsResult?.ok) mapping = resolve(group[i], registry, result.data, factsResult.data);
    else mapping = await retainMapping(tx, group[i].assetId, id, initial[i]);
    if (mapping.eligible && factsResult?.ok && !wrote && !invalidSnapshot) {
      let data: ReturnType<typeof compactFundamentals> | null = null;
      try { data = buildSnapshot ? buildSnapshot(mapping, factsResult.data, result.data, asOf, at) : compactFundamentals(buildFundamentals({ mapping, facts: factsResult.data, submissions: result.data, asOf, fetchedAt: at })); } catch { invalidSnapshot = true; }
      if (data && (['annual', 'quarterly', 'ttm'] as Mode[]).some(mode => hasMode(data!, mode))) { await writeFundamentals(tx, mapping, data, at); wrote = true; }
      if (!wrote && !invalidSnapshot) unavailable = unavailableReason(factsResult.data, data);
    }
    if (factsResult?.ok && !wrote && !invalidSnapshot) { if (!mapping.eligible) unavailable = unavailableReason(factsResult.data, null); mapping = await retainMapping(tx, group[i].assetId, id, { ...mapping, eligible: false, reason: unavailable }); }
    if (invalidSnapshot && factsResult?.ok) mapping = await retainMapping(tx, group[i].assetId, id, { ...mapping, eligible: false, reason: 'invalid_response' });
    await writeMapping(tx, asset, mapping, at);
  }

  if (invalidSnapshot) {
    await markFailure(tx, verified, 'fundamentals', 'invalid_response', at);
    await recordEvidence(tx, id, previousEvidence, attempts);
    const retryAt = new Date(nowMs + transientRetryMs);
    await writeProgress(tx, id, 'partial', 'invalid_response', at, retryAt.toISOString());
    return { outcome: 'failed', reason: 'invalid_response', retryAt, submissionsChecked: true, factsFetched: true, factsUpdated: false, supported: false };
  }

  if (factsResult?.ok) {
    await clearFailure(tx, id, 'fundamentals', at);
    await recordEvidence(tx, id, evidence, 0);
    const reason = wrote ? null : unavailable;
    await writeProgress(tx, id, wrote ? 'complete' : 'partial', reason, at, new Date(nowMs + limits.filingsMs).toISOString());
    return { outcome: wrote ? 'updated' : 'unchanged', reason, retryAt: new Date(nowMs + limits.filingsMs), submissionsChecked: true, factsFetched: true, factsUpdated: wrote, supported: wrote };
  }

  for (let i = 0; i < group.length; i++) if (initial[i].status === 'verified') { const asset = verifiedAssets.find(a => a.assetId === group[i].assetId)!; await writeMapping(tx, asset, await retainMapping(tx, group[i].assetId, id, initial[i]), at); }
  const priorReason = progress?.reason ?? null;
  await writeProgress(tx, id, 'complete', priorReason, at, new Date(nowMs + limits.filingsMs).toISOString());
  return { outcome: 'unchanged', reason: priorReason, retryAt: new Date(nowMs + limits.filingsMs), submissionsChecked: true, factsFetched: false, factsUpdated: false, supported: false };
}
