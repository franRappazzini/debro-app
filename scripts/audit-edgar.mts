// Controlled, opt-in CLI only: never call from a web request or scheduled distributed worker.
import postgres from 'postgres';
import {edgarDatabaseUrl} from '../lib/edgar/snapshots/config.mts';
import { withEdgarCoordinator } from '../lib/edgar/snapshots/coordinator.mts';
import { currentSecurities } from '../lib/edgar/snapshots/catalog.mts';
import type { EdgarError } from '../lib/edgar/client.mts';
import { resolve, type Mapping } from '../lib/edgar/identity.mts';
import type { Submissions, CompanyFacts } from '../lib/edgar/schema.mts';

const url=edgarDatabaseUrl(process.env);
if(!url)throw Error('EDGAR coordinator database unavailable');
const sql=postgres(url,{max:2,connect_timeout:6,idle_timeout:20,prepare:false});
try { await withEdgarCoordinator(sql,process.env.SEC_EDGAR_USER_AGENT,async (_tx,client)=>{
  const securities=await currentSecurities();
  const registry=await client.registry();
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
}); } catch { console.error('EDGAR audit unavailable'); process.exitCode=1; } finally { await sql.end(); }
