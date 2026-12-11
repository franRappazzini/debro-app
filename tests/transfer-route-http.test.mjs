import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createRequestLimit, privateHeaders } from "../lib/portfolio/api.mts";

const route = ts.transpileModule(readFileSync(new URL("../app/api/trading/transfer/route.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

async function transferRoute({ enabled = true, handle, runtime = {}, maxRequests = 12 } = {}) {
  const compiled = { exports: {} };
  const calls = [];
  vm.runInNewContext(route, {
    exports: compiled.exports, module: compiled, Response,
    process: { env: enabled ? { DEBRO_CANARY_WITHDRAW_ENABLED: "true" } : {} },
    require: id => {
      if (id.includes("portfolio/api")) return { privateHeaders, createRequestLimit: () => createRequestLimit(Date.now, maxRequests) };
      if (id.includes("canary-runtime")) return { getCanaryRuntime: async () => runtime.value ?? null };
      if (id.includes("transfer-http")) return { handleTransfer: async (request, token, load, allow) => {
        calls.push({ token });
        const loaded = await load();
        const identity = loaded === null ? null : await loaded.authorize(token, "fixture-wallet");
        if (!identity) return Response.json({ error: "unauthorized" }, { status: 401, headers: privateHeaders });
        return handle
          ? handle(loaded, identity, allow)
          : Response.json({ allow: allow(identity.userId) }, { status: 200, headers: privateHeaders });
      } };
      throw Error(id);
    },
  });
  const request = { cookies: { get: () => (handle === null ? undefined : { value: "fixture-token" }) } };
  const response = await compiled.exports.POST(request);
  return { response, body: await response.json(), calls };
}

test("the transfer route is disabled by default", async () => {
  const { response, body } = await transferRoute({ enabled: false });
  assert.equal(response.status, 404);
  assert.deepEqual(body, { error: "unavailable" });
});

test("the transfer route forwards the session cookie and closes when no runtime exists", async () => {
  const missing = await transferRoute({ runtime: { value: null } });
  assert.equal(missing.response.status, 401);
  const runtime = { reader: { authorize: async (_token, wallet) => ({ userId: "fixture-user", selectedWallet: wallet }) },
    storage: { hasHeldReservations: async () => false }, readPortfolio: async () => ({}), rpc: {} };
  const ok = await transferRoute({ runtime: { value: runtime } });
  assert.equal(ok.response.status, 200);
  assert.deepEqual(ok.body, { allow: true });
  assert.deepEqual(ok.calls, [{ token: "fixture-token" }]);
  const limited = await transferRoute({ runtime: { value: runtime }, maxRequests: 0 });
  assert.deepEqual(limited.body, { allow: false });
});
