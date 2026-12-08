import 'server-only';
import postgres from 'postgres';
import {edgarDatabaseUrl} from './config.mts';
import { loadSnapshot } from './store.mts';
import { readSnapshot, freshnessConfig } from './read.mts';
import { verifiedAssets } from '../../market-data/verified-assets.mts';
let sql:postgres.Sql|undefined;
export async function getEdgarSnapshot(assetId:string) {
  const asset=verifiedAssets.find(a=>a.assetId===assetId);if(!asset)return null;
  const url=edgarDatabaseUrl(process.env);
  if(!url)return {assetId,status:'unavailable' as const,reason:'storage_unavailable'};
  sql ??= postgres(url,{max:2,connect_timeout:6,idle_timeout:20,prepare:false});
  return readSnapshot(asset,await loadSnapshot(sql,assetId),Date.now(),freshnessConfig(process.env));
}
