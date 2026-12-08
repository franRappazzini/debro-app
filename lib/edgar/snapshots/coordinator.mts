import type postgres from 'postgres';
import {createEdgarClient} from '../client.mts';
const lockId=1839180137;
// All authorized network jobs use this same database and transaction lock.
// A separate connection persists cooldown even if the work transaction rolls back.
export async function withEdgarCoordinator<T>(sql:postgres.Sql,userAgent:string|undefined,work:(tx:postgres.TransactionSql,client:ReturnType<typeof createEdgarClient>)=>Promise<T>, options:{fetcher?:typeof fetch;now?:()=>number;sleep?:(ms:number)=>Promise<void>;random?:()=>number}={}):Promise<T> {
  if(sql.options.max<2)throw Error('EDGAR coordinator requires two database connections');
  return await sql.begin(async tx=>{
    const [lock]=await tx<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(${lockId}) AS locked`;
    if(!lock.locked)throw Error('edgar_ingestion_busy');
    const [control]=await sql<{ready:boolean}[]>`SELECT now()>=GREATEST(next_allowed_at,cooldown_until) AS ready FROM debro_edgar.provider_control WHERE id=true`;
    if(!control?.ready)throw Error('edgar_cooldown');
    const client=createEdgarClient({...options,userAgent,onCooldown:async(until)=>{
      // Infinity means an unrepresentable Retry-After: fail closed far into the future.
      const time=Number.isFinite(until) && until<=253402300799000?new Date(until).toISOString():'infinity';
      await sql`UPDATE debro_edgar.provider_control SET cooldown_until=GREATEST(cooldown_until,${time}::text::timestamptz) WHERE id=true`;
    }});
    try{return await work(tx,client);}finally{await sql`UPDATE debro_edgar.provider_control SET next_allowed_at=GREATEST(next_allowed_at,now()+interval '1 second') WHERE id=true`;}
  }) as T;
}
