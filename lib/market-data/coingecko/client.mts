export class RateLimited extends Error { readonly retryAfter: string | null; constructor(retryAfter: string | null) { super("market_data_rate_limited"); this.retryAfter = retryAfter; } }
const base="https://pro-api.coingecko.com/api/v3";
export async function cgGet(path:string, fetcher:typeof fetch=fetch):Promise<unknown>{
  const key=process.env.DEBRO_ENVIRONMENT === "gecko-mainnet"
    ? process.env.DEBRO_CANARY_COINGECKO_API_KEY : process.env.COINGECKO_API_KEY;
  if(!key) throw new Error("market_data_unavailable");
  for(let attempt=0;attempt<2;attempt++){
    let response:Response;
    try{response=await fetcher(`${base}${path}`,{method:"GET",headers:{"x-cg-pro-api-key":key,Accept:"application/json"},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10_000)});}
    catch{if(attempt===0)continue;throw new Error("market_data_unavailable");}
    if(response.status===429)throw new RateLimited(response.headers.get("retry-after"));
    if(response.status===401||response.status===403)throw new Error("market_data_unavailable");
    if(response.status>=500&&response.status<=599&&attempt===0)continue;
    if(!response.ok)throw new Error("market_data_unavailable");
    return response.json();
  }
  throw new Error("market_data_unavailable");
}
