import type postgres from 'postgres';
import {fundamentalsVersion} from '../fundamentals/engine.mts';
import {snapshotSchemaVersion} from './compact.mts';
import type { SnapshotRow } from './read.mts';
export async function loadSnapshot(sql:postgres.Sql,assetId:string):Promise<SnapshotRow|null> {
  const rows=await sql<SnapshotRow[]>`SELECT m.security,m.status,m.cik,m.eligible,m.evidence,m.checked_at,
    f.fundamentals,f.methodology_version AS fundamentals_methodology_version,f.fundamentals_checked_at,f.fundamentals_built_at,fa.fundamentals_attempted_at,fa.fundamentals_error,
    l.filings,l.filings_checked_at,l.filings_built_at,la.filings_attempted_at,la.filings_error
    FROM debro_edgar.security_mapping m
    LEFT JOIN LATERAL (SELECT * FROM debro_edgar.issuer_snapshots s WHERE s.cik=m.cik AND (s.fundamentals IS NULL OR s.fundamentals->>'schemaVersion'=${snapshotSchemaVersion})
      ORDER BY (s.fundamentals IS NOT NULL) DESC,(s.methodology_version=${fundamentalsVersion}) DESC,s.fundamentals_checked_at DESC NULLS LAST LIMIT 1) f ON true
    LEFT JOIN LATERAL (SELECT * FROM debro_edgar.issuer_snapshots s WHERE s.cik=m.cik
      ORDER BY (s.filings IS NOT NULL) DESC,s.filings_checked_at DESC NULLS LAST LIMIT 1) l ON true
    LEFT JOIN LATERAL (SELECT s.fundamentals_attempted_at,s.fundamentals_error FROM debro_edgar.issuer_snapshots s WHERE s.cik=m.cik AND s.methodology_version=${fundamentalsVersion} AND s.fundamentals_attempted_at IS NOT NULL ORDER BY s.fundamentals_attempted_at DESC LIMIT 1) fa ON true
    LEFT JOIN LATERAL (SELECT s.filings_attempted_at,s.filings_error FROM debro_edgar.issuer_snapshots s WHERE s.cik=m.cik AND s.methodology_version=${fundamentalsVersion} AND s.filings_attempted_at IS NOT NULL ORDER BY s.filings_attempted_at DESC LIMIT 1) la ON true
    WHERE m.asset_id=${assetId} LIMIT 1`;
  return rows[0]??null;
}
