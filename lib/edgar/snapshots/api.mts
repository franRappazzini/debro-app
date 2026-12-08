import {privateHeaders} from '../../portfolio/api.mts';
type Dependencies={configured:()=>boolean;verify:(token:string|undefined)=>Promise<unknown>;load:(assetId:string)=>Promise<unknown|null>};
export function createSnapshotHandler(deps:Dependencies) {
  const json=(body:unknown,status=200)=>Response.json(body,{status,headers:privateHeaders});
  return async function handle(input:{token:string|undefined;assetId:string;hasQuery:boolean}) {
    try {
      if(!deps.configured())return json({error:'authentication_unavailable'},503);
      if(!await deps.verify(input.token))return json({error:'unauthorized'},401);
    } catch {return json({error:'authentication_unavailable'},503);}
    if(input.hasQuery||!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(input.assetId))return json({error:'invalid_request'},400);
    try {const value=await deps.load(input.assetId);return value?json(value):json({error:'not_found'},404);} catch {return json({error:'fundamentals_unavailable'},503);}
  };
}
