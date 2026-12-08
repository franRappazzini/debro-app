import {privateHeaders,createRequestLimit} from '../../portfolio/api.mts';
type Identity={userId:string};
type Dependencies={configured:()=>boolean;verify:(token:string|undefined)=>Promise<Identity|null>;load:(assetId:string)=>Promise<unknown|null>;allow?:(userId:string)=>boolean};
export function createSnapshotHandler(deps:Dependencies) {
  const json=(body:unknown,status=200)=>Response.json(body,{status,headers:privateHeaders});
  const allow=deps.allow??createRequestLimit();
  return async function handle(input:{token:string|undefined;assetId:string;hasQuery:boolean}) {
    let identity:Identity|null;
    try {
      if(!deps.configured())return json({error:'authentication_unavailable'},503);
      identity=await deps.verify(input.token);
    } catch {return json({error:'authentication_unavailable'},503);}
    if(!identity)return json({error:'unauthorized'},401);
    if(input.hasQuery||!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(input.assetId))return json({error:'invalid_request'},400);
    if(!allow(identity.userId))return Response.json({error:'rate_limited'},{status:429,headers:{...privateHeaders,'Retry-After':'60'}});
    try {const value=await deps.load(input.assetId);return value?json(value):json({error:'not_found'},404);} catch {return json({error:'fundamentals_unavailable'},503);}
  };
}
