// Controlled, opt-in CLI only: never call from a web request or scheduled distributed worker.
import { open, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifiedAssets } from '../lib/market-data/verified-assets.mts';
import { createEdgarClient, type EdgarError } from '../lib/edgar/client.mts';
import { resolve, type Security, type Mapping } from '../lib/edgar/identity.mts';
import type { Submissions, CompanyFacts } from '../lib/edgar/schema.mts';

const lockPath = join(tmpdir(), 'debro-edgar-audit.lock');
const lock = await open(lockPath, 'wx');
try {
  const nodes: Record<string, unknown>[] = [];
  for (let page = 0; page < 50; page++) {
    const r = await fetch(`https://api.xstocks.fi/api/v2/public/assets?network=Solana&page=${page}&pageSize=100`, { signal: AbortSignal.timeout(15000), redirect: 'error', headers: { Accept: 'application/json' } });
    if (!r.ok || !r.headers.get('content-type')?.includes('json')) throw Error('xStocks catalog unavailable');
    const limit = 10_000_000;
    if (Number(r.headers.get('content-length')) > limit || !r.body) throw Error('Invalid xStocks catalog size');
    const reader = r.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
    for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.byteLength; if (bytes > limit) { await reader.cancel(); throw Error('Invalid xStocks catalog size'); } chunks.push(part.value); }
    const buffer = new Uint8Array(bytes); let offset = 0; for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.length; }
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    if (!Array.isArray(body.nodes) || body.nodes.length > 100 || body.page?.currentPage !== page || typeof body.page.hasNextPage !== 'boolean') throw Error('Invalid xStocks catalog');
    nodes.push(...body.nodes);
    if (!body.page.hasNextPage) break;
    if (!body.nodes.length || page === 49) throw Error('Incomplete xStocks catalog');
  }
  const client = createEdgarClient({ userAgent: process.env.SEC_EDGAR_USER_AGENT });
  const registry = await client.registry();
  const securities = verifiedAssets.map((asset): Security => {
    const candidates = nodes.filter(n => n.symbol === asset.symbol && n.underlyingSymbol === asset.underlyingSymbol && n.underlyingIsin === asset.underlyingIsin && Array.isArray(n.deployments) && n.deployments.some((d: {network?: unknown; address?: unknown}) => d.network === 'Solana' && d.address === asset.mint));
    const underlying = candidates.length === 1 && candidates[0].underlying && typeof candidates[0].underlying === 'object' ? candidates[0].underlying as { exchange?: { abbreviation?: unknown } } : null;
    return { assetId: asset.assetId, issuerId: 'xstocks-ecosystem', underlyingSymbol: asset.underlyingSymbol, underlyingIsin: asset.underlyingIsin, classification: asset.classification, exchange: typeof underlying?.exchange?.abbreviation === 'string' ? underlying.exchange.abbreviation : null };
  });
  const submissions = new Map<string, Submissions | null>(), facts = new Map<string, CompanyFacts | null>();
  const failures = new Map<string, { error: EdgarError; status?: number }>();
  const references = new Set(['0000320193', '0001045810', '0001318605', '0000789019', '0001535527']);
  if (registry.ok) {
    for (const security of securities) {
      const candidate = resolve(security, registry.data);
      if (!candidate.candidateCik || !security.exchange) continue;
      if (!submissions.has(candidate.candidateCik)) { const result = await client.submissions(candidate.candidateCik); submissions.set(candidate.candidateCik, result.ok ? result.data : null); if (!result.ok) failures.set(candidate.candidateCik, { error: result.error, ...(result.status === undefined ? {} : { status: result.status }) }); }
      if (references.has(candidate.candidateCik) && !facts.has(candidate.candidateCik)) { const result = await client.companyFacts(candidate.candidateCik); facts.set(candidate.candidateCik, result.ok ? result.data : null); }
    }
  }
  const coverage: (Mapping & { diagnostic?: { error: EdgarError; status?: number } })[] = securities.map(security => {
    if (!registry.ok) return { security, status: 'unavailable', reason: `SEC registry ${registry.error}`, eligible: false };
    const candidate = resolve(security, registry.data); const id = candidate.candidateCik;
    if (id && submissions.has(id) && !submissions.get(id)) return { ...candidate, status: 'unavailable', reason: `Submissions ${failures.get(id)?.error ?? 'unavailable'}`, diagnostic: failures.get(id) };
    return resolve(security, registry.data, id ? submissions.get(id) : null, id ? facts.get(id) : null);
  });
  const counts: Record<string, number> = {}; for (const row of coverage) { const key = row.eligible ? 'eligible' : row.profile === 'fund' ? 'fund' : row.profile === 'foreign' || row.profile === 'specialized' ? row.profile : row.status; counts[key] = (counts[key] ?? 0) + 1; }
  console.log(JSON.stringify({ asOf: new Date().toISOString(), environment: 'gecko-mainnet', catalog: 'lib/market-data/verified-assets.snapshot.json', exchangeSource: 'https://api.xstocks.fi/api/v2/public/assets?network=Solana', registry: registry.ok ? { status: 'ok', bytes: registry.bytes } : registry, totalAssets: securities.length, distinctRegistrantCandidates: submissions.size, counts, coverage }, null, 2));
  if (!registry.ok) process.exitCode = 1;
} finally { await lock.close(); await unlink(lockPath); }
