import test from "node:test";
import assert from "node:assert/strict";
import { requestToken, nativeMutation } from "../lib/auth/mobile.mts";
test("invalid explicit credentials never select ambient credentials",()=>{
 const req = (authorization:string)=>new Request("https://example.org",{headers:{authorization}});
 assert.equal(requestToken(req("invalid"),"cookie"),undefined);
 assert.equal(requestToken(req("Bearer native"),"cookie"),"native");
 assert.equal(requestToken(new Request("https://example.org"),"cookie"),"cookie");
});
test("native mutation requires explicit token, session scope and no ambient credentials",()=>{
 const ok=(extra:Record<string,string>)=>nativeMutation(new Request("https://example.org",{method:"POST",headers:{
 authorization:"Bearer native","content-type":"application/json; charset=utf-8","x-debro-session-scope":"a".repeat(64),...extra}}));
 assert.ok(ok({}));
 for(const h of ["origin","cookie","sec-fetch-site","authorization","x-debro-session-scope"])assert.ok(!ok({[h]:"invalid"}));
});
