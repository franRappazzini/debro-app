// Opt-in single-process audit. No user request or application route starts this script.
import { readFile } from 'node:fs/promises';
import { createEdgarClient } from '../lib/edgar/client.mts';
import { resolve, type Security } from '../lib/edgar/identity.mts';

const snapshot = JSON.parse(await readFile(new URL('../lib/market-data/rwa-mapping.snapshot.json', import.meta.url), 'utf8')) as Array<{ assetId: string; issuerId: string; underlyingSymbol: string; underlyingIsin: string | null; classification: string | null }>;
const client = createEdgarClient({ userAgent: process.env.SEC_EDGAR_USER_AGENT });
const result = await client.registry();
const rows = snapshot.map((asset): Security => ({ ...asset, exchange: null }));
const coverage = rows.map(security => result.ok ? resolve(security, result.data) : { security, status: 'unavailable', reason: `SEC registry ${result.error}`, eligible: false });
const counts: Record<string, number> = {}; for (const entry of coverage) counts[entry.status] = (counts[entry.status] ?? 0) + 1;
console.log(JSON.stringify({ asOf: new Date().toISOString(), environment: 'gecko-mainnet', catalog: 'lib/market-data/rwa-mapping.snapshot.json', totalAssets: rows.length, distinctIssuerIds: new Set(rows.map(r => r.issuerId)).size, counts, coverage }, null, 2));
if (!result.ok) process.exitCode = 1;
