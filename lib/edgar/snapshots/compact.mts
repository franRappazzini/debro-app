import type { Point, buildFundamentals } from '../fundamentals/engine.mts';
import type { Source, Period } from '../normalization/model.mts';
type Fundamentals = ReturnType<typeof buildFundamentals>;
type Node = { id:string; period:Period; value:number|null; status:Point['status']; unit:string; scope:Point['scope']; formulaId:number; sources:number[]; inputs:number[] };
export const snapshotSchemaVersion='1.0.0';
// Deduplicate provenance and operand nodes; numbers and point statuses are unchanged.
export function compactFundamentals(value: Fundamentals) {
  const sources:Source[]=[],nodes:Node[]=[],formulas:string[]=[],sourceIds=new Map<string,number>(),nodeIds=new Map<string,number>(),formulaIds=new Map<string,number>();
  function formulaId(formula:string) {const old=formulaIds.get(formula);if(old!==undefined)return old;const id=formulas.length;formulas.push(formula);formulaIds.set(formula,id);return id;}
  function sourceId(source:Source) {const key=JSON.stringify(source), old=sourceIds.get(key);if(old!==undefined)return old;const id=sources.length;sources.push(source);sourceIds.set(key,id);return id;}
  function nodeId(point:Point):number {const node:Node={id:point.id,period:point.period,value:point.value,status:point.status,unit:point.unit,scope:point.scope,formulaId:formulaId(point.formula),sources:point.sources.map(sourceId),inputs:point.inputs.map(nodeId)};const key=JSON.stringify(node),old=nodeIds.get(key);if(old!==undefined)return old;const id=nodes.length;nodes.push(node);nodeIds.set(key,id);return id;}
  const series=(data:Record<string,Point[]>)=>Object.fromEntries(Object.entries(data).map(([id,points])=>[id,points.map(nodeId)]));
  const summary=(data:Record<string,Point|null>)=>Object.fromEntries(Object.entries(data).map(([id,point])=>[id,point?nodeId(point):null]));
  const result={schemaVersion:snapshotSchemaVersion,methodologyVersion:value.methodologyVersion,issuer:value.issuer,currency:value.currency,asOf:value.asOf,fetchedAt:value.fetchedAt,metadata:value.metadata,annual:series(value.annual),quarterly:series(value.quarterly),ttm:series(value.ttm),currentTtm:summary(value.currentTtm),priorTtm:summary(value.priorTtm),nodes,sources,formulas};
  if(nodes.length>10000 || sources.length>10000 || Buffer.byteLength(JSON.stringify(result),'utf8')>1_000_000) throw Error('Snapshot exceeds bounded size');
  return result;
}
