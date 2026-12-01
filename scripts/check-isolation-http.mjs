// Local synthetic fixture only; never prints the synthetic token or response body.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const cookie = readFileSync("/tmp/debro-xstocks-browser-cookie.txt", "utf8").split(";")[0];
const chart = await fetch("http://localhost:4201/");
assert.equal(chart.status, 200);
assert.equal(chart.headers.get("set-cookie"), null);
const csp = chart.headers.get("content-security-policy");
assert.ok(csp?.includes("frame-ancestors http://127.0.0.1:3199"));
assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https:\/\/\*/);
assert.equal((await fetch("http://localhost:4201/", { headers: { cookie: "probe=1" } })).status, 404);
const api = await fetch("http://127.0.0.1:3199/api/portfolio", { headers: { cookie, origin: "http://localhost:4201" } });
assert.equal(api.status, 200);
assert.equal(api.headers.get("access-control-allow-origin"), null);
assert.match(api.headers.get("cache-control") || "", /private, no-store/);
console.log("Local host rejects cookie-bearing requests; authenticated portfolio responds without CORS permission and with private no-store headers.");
