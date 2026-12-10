import {test} from 'node:test';import assert from 'node:assert/strict';import {verifiedAssets} from '../../lib/market-data/verified-assets.mts';import {readSnapshot,type SnapshotRow} from '../../lib/edgar/snapshots/read.mts';import {archiveUrl} from '../../lib/edgar/snapshots/filings.mts';import {missingStorage} from '../../lib/edgar/snapshots/storage.mts';
const asset=verifiedAssets.find(a=>a.assetId==='aaplx')!,now=Date.parse('2026-12-08T20:00:00Z'),stamp='2026-12-08T19:00:00Z';
const row:SnapshotRow={security:{assetId:asset.assetId,mint:asset.mint,underlyingSymbol:asset.underlyingSymbol,underlyingIsin:asset.underlyingIsin,classification:asset.classification,exchange:'NASDAQ'},status:'verified',cik:'0000320193',eligible:true,evidence:{registrant:{cik:'0000320193',name:'Apple'}},checked_at:stamp,fundamentals:{issuer:{cik:'0000320193'}},fundamentals_methodology_version:'1.1.0',fundamentals_checked_at:stamp,fundamentals_built_at:stamp,fundamentals_attempted_at:stamp,fundamentals_error:null,filings:[{form:'10-K',filingDate:'2026-11-03',reportDate:'2026-09-26',accession:'0000320193-26-000026',documentUrl:'https://www.sec.gov/Archives/edgar/data/320193/000032019326000026/aapl-20260926.htm'},{form:'8-K',filingDate:'2026-11-04',reportDate:null,accession:'0000320193-26-000028',documentUrl:'https://evil.example/a.htm'}],filings_checked_at:stamp,filings_built_at:stamp,filings_attempted_at:stamp,filings_error:null};
test('current catalog identity and independent freshness are enforced',()=>{const ok=readSnapshot(asset,row,now);assert.equal(ok.status,'available');assert.ok('filings' in ok&&ok.filings.data.length===1);assert.equal(readSnapshot({...asset,mint:'other'},row,now).status,'unavailable');const stale=readSnapshot(asset,{...row,filings_attempted_at:'2026-12-08T19:30:00Z',filings_error:'timeout'},now);assert.equal(stale.status,'available');assert.ok('filings' in stale&&stale.filings.status==='stale');const corrupt=readSnapshot(asset,{...row,fundamentals:{issuer:{cik:'0000000001'}}},now);assert.equal(corrupt.status,'unavailable');assert.ok('filings' in corrupt&&corrupt.filings?.status==='available');assert.equal(readSnapshot(asset,{...row,checked_at:'2026-01-01T00:00:00Z'},now).status,'stale');const staleMapping=readSnapshot(asset,{...row,checked_at:'2026-01-01T00:00:00Z'},now);assert.equal(staleMapping.reason,'mapping_stale');assert.ok('fundamentals' in staleMapping&&staleMapping.fundamentals?.data);assert.ok('filings' in staleMapping&&staleMapping.filings?.status==='available');});

test('unverified issuer and unsupported profiles have distinct honest states',()=>{
 assert.equal(readSnapshot(asset,{...row,status:'unmapped',cik:null,eligible:false},now).status,'unavailable');
 const pending=readSnapshot(asset,{...row,eligible:false,evidence:{registrant:{cik:'0000320193'},profile:'unknown'}},now);assert.equal(pending.status,'pending');assert.ok('filings' in pending&&pending.filings?.status==='available');
 const unsupported=readSnapshot(asset,{...row,eligible:false,evidence:{registrant:{cik:'0000320193'},profile:'specialized'}},now);assert.equal(unsupported.status,'pending');
});
test('an oversized stored filings array is bounded rather than blanked',()=>{const many=Array.from({length:200},(_,i)=>{const accession=`0000320193-26-${String(100000+i)}`;return {form:'8-K',filingDate:'2026-11-04',reportDate:null,accession,documentUrl:archiveUrl('0000320193',accession,`a${i}.htm`)!};});const big=readSnapshot(asset,{...row,filings:many},now);assert.equal(big.status,'available');assert.ok('filings' in big&&big.filings.data.length===150);});
test('missing storage is distinguished from other database failures',()=>{assert.equal(missingStorage({code:'42P01'}),true);assert.equal(missingStorage({code:'3F000'}),true);assert.equal(missingStorage({code:'28P01'}),false);assert.equal(missingStorage(new Error('unavailable')),false);});
test('unsupported classifications expose distinct reasons without inventing a registrant',()=>{
 const fund=verifiedAssets.find(a=>a.classification==='etf')!;
 const base={...row,security:{...row.security,assetId:fund.assetId,mint:fund.mint,underlyingSymbol:fund.underlyingSymbol,underlyingIsin:fund.underlyingIsin,classification:fund.classification},status:'unsupported',cik:null,eligible:false};
 assert.equal(readSnapshot(fund,base,now).reason,'fund_profile');
 const unknown={...fund,classification:'unknown' as const};
 assert.equal(readSnapshot(unknown,{...base,security:{...base.security,classification:'unknown'}},now).reason,'classification_unknown');
});
test('predecessor XOM security fails closed even with persisted fundamentals and filings',()=>{
 const xom=verifiedAssets.find(a=>a.assetId==='xomx')!;
 const stored={...row,security:{...row.security,assetId:xom.assetId,mint:xom.mint,underlyingSymbol:xom.underlyingSymbol,underlyingIsin:xom.underlyingIsin,classification:xom.classification},cik:'0002115436',evidence:{registrant:{cik:'0002115436'},profile:'operating'},fundamentals:{issuer:{cik:'0002115436'}}};
 const result=readSnapshot(xom,stored,now);assert.equal(result.status,'unavailable');assert.equal(result.reason,'security_identity_unverified');assert.ok(!('filings' in result));assert.ok(!('fundamentals' in result));
 assert.equal(readSnapshot(xom,null,now).reason,'security_identity_unverified');
 assert.equal(readSnapshot({...xom,underlyingIsin:'US30233Q1085'},stored,now).reason,'security_identity_changed');
});
test('display freshness defaults are 96h filings, 8 days fundamentals and 30 days mapping',()=>{
 const hour=3600000,at=(hours:number)=>new Date(now-hours*hour).toISOString();
 const freshFilings=readSnapshot(asset,{...row,filings_checked_at:at(95)},now);assert.ok('filings' in freshFilings&&freshFilings.filings!.status==='available');
 const oldFilings=readSnapshot(asset,{...row,filings_checked_at:at(97)},now);assert.ok('filings' in oldFilings&&oldFilings.filings!.status==='stale');
 const freshFundamentals=readSnapshot(asset,{...row,fundamentals_checked_at:at(7*24)},now);assert.ok('fundamentals' in freshFundamentals&&freshFundamentals.fundamentals!.status==='available');
 const oldFundamentals=readSnapshot(asset,{...row,fundamentals_checked_at:at(9*24)},now);assert.ok('fundamentals' in oldFundamentals&&oldFundamentals.fundamentals!.status==='stale');
 const freshMapping=readSnapshot(asset,{...row,checked_at:at(29*24)},now);assert.equal(freshMapping.status,'available');
 const oldMapping=readSnapshot(asset,{...row,checked_at:at(31*24)},now);assert.equal(oldMapping.status,'stale');assert.equal(oldMapping.reason,'mapping_stale');
});
