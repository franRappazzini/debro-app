import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { createDevelopmentAttestationHandler } from "../lib/runtime/development-attestation-request.mts";
import { attestDevelopmentMainnet, pinnedDevelopmentDatabase } from "../lib/runtime/development-mainnet-attestation.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";

const key = generateKeyPairSync("ed25519");
const secret = "fixture-sensitive-value";
const time = 1_800_000_000_000;
const hostname = "debro-fixture.vercel.app";
const path = "/api/internal/development-attestation";
const commit = "a".repeat(40);
const rpcOrigin = "https://rpc.fixture.invalid";
const rpcUrl = `${rpcOrigin}/${secret}`;
const rpcUrlSha256 = createHash("sha256").update(rpcUrl).digest("hex");
const pooledHost = "development-pooler.fixture.invalid";
const directHost = "development.fixture.invalid";
const databaseUrl = (host: string) => `postgresql://debro_development_market:${secret}@${host}/neondb?sslmode=require`;
const env = {
  DEBRO_RUNTIME_ATTESTATION_ENABLED: "true",
  DEBRO_RUNTIME_ATTESTATION_REPLAY_POLICY: "owner-approved-bounded-repeat",
  DEBRO_RUNTIME_ATTESTATION_OWNER_PUBLIC_KEY: key.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
  DEBRO_RUNTIME_ATTESTATION_APPROVED_COMMIT: commit,
  VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview", VERCEL_GIT_PROVIDER: "github",
  VERCEL_GIT_REPO_OWNER: "franrappazzini", VERCEL_GIT_REPO_SLUG: "debro-app", VERCEL_GIT_COMMIT_REF: "development",
  VERCEL_GIT_COMMIT_SHA: commit, VERCEL_DEPLOYMENT_ID: "dpl_fixture", VERCEL_PROJECT_ID: "prj_fixture", VERCEL_URL: hostname,
  DATABASE_URL: databaseUrl(pooledHost), DATABASE_URL_UNPOOLED: databaseUrl(directHost),
  DEBRO_DEV_EXPECTED_POOLED_HOST: pooledHost, DEBRO_DEV_EXPECTED_DIRECT_HOST: directHost,
  DEBRO_DEVELOPMENT_PRIVY_APP_ID: "fixture-app", DEBRO_DEVELOPMENT_PRIVY_CLIENT_ID: "fixture-client",
  NEXT_PUBLIC_PRIVY_APP_ID: "fixture-app", NEXT_PUBLIC_PRIVY_CLIENT_ID: "fixture-client",
  DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: secret, DEBRO_DEVELOPMENT_RPC_URL: rpcUrl,
  DEBRO_DEVELOPMENT_RPC_ORIGIN: rpcOrigin, DEBRO_DEVELOPMENT_RPC_URL_SHA256: rpcUrlSha256,
};

const claims = {
  iss: "debro-owner", aud: "debro:development:runtime-attestation:v1", method: "POST", path,
  replay: "owner-approved-bounded-repeat", nonce: "1".repeat(32), issuedAt: time, expiresAt: time + 60_000,
  phase: "quota-only", pooledHost, directHost, privyApp: "fixture-app", privyClient: "fixture-client",
  rpcOrigin, rpcUrlSha256, project: env.VERCEL_PROJECT_ID, deployment: env.VERCEL_DEPLOYMENT_ID, commit, hostname,
};

function signed(payload = JSON.stringify(claims), privateKey = key.privateKey) {
  const encoded = `v1.${Buffer.from(payload).toString("base64url")}`;
  return `${encoded}.${sign(null, Buffer.from(encoded), privateKey).toString("base64url")}`;
}

function request(body = signed(), opt: { url?: string; method?: string; headers?: HeadersInit; signal?: AbortSignal } = {}) {
  const headers = new Headers(opt.headers);
  if (!headers.has("host")) headers.set("host", hostname);
  if (!headers.has("content-type")) headers.set("content-type", "application/octet-stream");
  return new Request(opt.url ?? `https://${hostname}${path}`, {
    method: opt.method ?? "POST", body: opt.method === "GET" ? null : body, headers, signal: opt.signal,
  });
}

test("only exact first-party runtime and specifically approved repeat policy admit the signed request", async () => {
  const mutations = [
    { DEBRO_RUNTIME_ATTESTATION_ENABLED: undefined }, { DEBRO_RUNTIME_ATTESTATION_ENABLED: "false" },
    { DEBRO_RUNTIME_ATTESTATION_REPLAY_POLICY: undefined }, { DEBRO_RUNTIME_ATTESTATION_OWNER_PUBLIC_KEY: "bad" },
    { DEBRO_RUNTIME_ATTESTATION_APPROVED_COMMIT: "b".repeat(40) },
    { VERCEL: undefined }, { VERCEL_ENV: "production" }, { VERCEL_TARGET_ENV: "dubious" },
    { VERCEL_GIT_PROVIDER: "gitlab" }, { VERCEL_GIT_REPO_OWNER: "fork" }, { VERCEL_GIT_REPO_SLUG: "other" },
    { VERCEL_GIT_COMMIT_REF: "gecko-mainnet" }, { VERCEL_GIT_COMMIT_SHA: "b".repeat(40) },
    { VERCEL_URL: "another.vercel.app" }, { VERCEL_PROJECT_ID: "prj_other" }, { VERCEL_DEPLOYMENT_ID: "dpl_other" },
    { DEBRO_DEV_EXPECTED_POOLED_HOST: "another.fixture.invalid" },
  ];
  for (const mutation of mutations) {
    const handler = createDevelopmentAttestationHandler({
      environment: () => ({ ...env, ...mutation }), now: () => time, probe: () => assert.fail("unexpected probe"),
    });
    const response = await handler(request());
    assert.equal(response.status, 404, JSON.stringify(mutation));
    assert.equal(await response.text(), "");
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("denies wrong methods, aliases, malformed input, forged capabilities and expired authorization", async () => {
  const handler = createDevelopmentAttestationHandler({
    environment: () => env, now: () => time, probe: () => assert.fail("unexpected probe"),
  });
  const payloads = [
    { expiresAt: time }, { issuedAt: time + 1 }, { expiresAt: time + 60_001 }, { phase: "post-migration" },
    { aud: "other" }, { iss: "other" }, { method: "GET" }, { path: "/other" }, { replay: "one-use" },
    { deployment: "dpl_other" }, { hostname: "another.vercel.app" }, { rpcOrigin: `${rpcOrigin}/a` },
    { rpcUrlSha256: undefined }, { privateKey: "unexpected" },
  ];
  const duplicate = JSON.stringify(claims).replace('"iss":', '"iss":"debro-owner","iss":');
  const canceled = AbortSignal.abort();
  for (const candidate of [
    request(undefined, { method: "GET" }),
    request(undefined, { url: `https://alias.example${path}` }),
    request(undefined, { url: `https://${hostname}${path}?debug=1` }),
    request(undefined, { headers: { host: "alias.example" } }),
    request(undefined, { headers: { origin: `https://${hostname}` } }),
    request(undefined, { headers: { cookie: "unrelated" } }),
    request(undefined, { headers: { "content-type": "text/plain" } }),
    request(undefined, { headers: { "content-encoding": "gzip" } }),
    request(undefined, { headers: { "content-length": "2049" } }),
    request(undefined, { headers: { "content-length": "1" } }),
    request(undefined, { signal: canceled }),
    request("x".repeat(2049)),
    request(signed(duplicate)),
    request(signed(JSON.stringify(claims), generateKeyPairSync("ed25519").privateKey)),
    ...payloads.map(changes => request(signed(JSON.stringify({ ...claims, ...changes })))),
  ]) {
    const response = await handler(candidate);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "");
  }
});

test("the original probe receives independently signed pins and exposes only a fixed verdict", async () => {
  const checks = {
    database: async (options: NonNullable<ReturnType<typeof pinnedDevelopmentDatabase>>) => {
      assert.deepEqual(options.ssl, { rejectUnauthorized: true, servername: options.host });
      assert.equal(options.password, secret);
      return "verified" as const;
    },
    rpcGenesis: async (url: URL) => {
      assert.equal(url.origin, rpcOrigin);
      return walletNetworks.mainnet.genesis;
    },
    privyApp: async (app: string, appSecret: string) => {
      assert.equal(appSecret, secret);
      return app;
    },
  };
  const handler = createDevelopmentAttestationHandler({
    environment: () => env, now: () => time, probe: (bindings, signal) => attestDevelopmentMainnet(bindings, checks, signal),
  });
  const response = await handler(request());
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { status: "verified" });
  assert.equal((await handler(request())).status, 404);
  const unexpected = createDevelopmentAttestationHandler({
    environment: () => env, now: () => time, probe: async () => { throw new Error(secret); },
  });
  assert.deepEqual(await (await unexpected(request())).json(), { status: "failed" });
});

test("read-only probe may repeat on a separate worker but rejects replay in the same warm instance", async () => {
  let calls = 0;
  const build = () => createDevelopmentAttestationHandler({
    environment: () => env, now: () => time, probe: async () => {
      calls++;
      return { status: "failed" } as const;
    },
  });
  const firstWorker = build();
  const secondWorker = build();
  const results = await Promise.all([firstWorker(request()), firstWorker(request()), secondWorker(request())]);
  assert.equal(results.filter(response => response.status === 404).length, 1);
  assert.equal(calls, 2);
});

test("request cancellation reaches the in-flight probe and prevents later provider reads", async () => {
  const controller = new AbortController();
  const visited: string[] = [];
  const handler = createDevelopmentAttestationHandler({
    environment: () => env, now: () => time, probe: (bindings, signal) => attestDevelopmentMainnet(bindings, {
      database: async (options, deadline) => {
        visited.push(options.host);
        controller.abort();
        assert.equal(deadline?.aborted, true);
        return "database-unavailable";
      },
      rpcGenesis: async () => { visited.push("RPC"); },
      privyApp: async () => { visited.push("Privy"); return ""; },
    }, signal),
  });
  const response = await handler(request(undefined, { signal: controller.signal }));
  assert.deepEqual(await response.json(), { status: "timed-out" });
  assert.deepEqual(visited, [pooledHost]);
});

test("split-role authorization requires the matching server profile and both market logins plus journal attestation", async () => {
  const transactionUrl = `postgresql://debro_development_transactions:${secret}@${pooledHost}/neondb?sslmode=verify-full`;
  const splitEnvironment = {
    ...env, DEBRO_RUNTIME_ATTESTATION_STORAGE_PROFILE: "split-role",
    DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL: transactionUrl,
  };
  const body = signed(JSON.stringify({ ...claims, phase: "split-role" }));
  const makeHandler = (settings: Record<string, string | undefined>, transactionVerified: boolean) => {
    const visited: string[] = [];
    const handler = createDevelopmentAttestationHandler({
      environment: () => settings, now: () => time,
      probe: (bindings, signal, storage) => attestDevelopmentMainnet(bindings, {
        database: async () => assert.fail("the quota-only probe must not accept a split-role schema"),
        marketDatabase: async (options, deadline) => {
          assert.equal(deadline, signal);
          assert.equal(options.user, "debro_development_market");
          assert.deepEqual(options.ssl, { rejectUnauthorized: true, servername: options.host });
          visited.push(options.host);
          return "verified";
        },
        transactionDatabase: async (configured, appId, host, deadline) => {
          assert.equal(appId, claims.privyApp);
          assert.equal(host, pooledHost);
          assert.equal(deadline, signal);
          assert.equal(configured.DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL, transactionUrl);
          visited.push("journal");
          return transactionVerified ? "verified" : "unverified";
        },
        rpcGenesis: async () => walletNetworks.mainnet.genesis,
        privyApp: async () => claims.privyApp,
      }, signal, storage),
    });
    return { handler, visited };
  };

  const matching = makeHandler(splitEnvironment, true);
  assert.deepEqual(await (await matching.handler(request(body))).json(), { status: "verified" });
  assert.deepEqual(matching.visited, [pooledHost, directHost, "journal"]);

  const denied = makeHandler(env, true);
  assert.equal((await denied.handler(request(body))).status, 404);
  assert.deepEqual(denied.visited, []);

  const oldPhase = makeHandler(splitEnvironment, true);
  assert.equal((await oldPhase.handler(request())).status, 404);
  assert.deepEqual(oldPhase.visited, []);

  const wrongRole = makeHandler({ ...splitEnvironment, DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL: databaseUrl(pooledHost) }, true);
  assert.deepEqual(await (await wrongRole.handler(request(body))).json(), { status: "database-configuration-mismatch" });
  assert.deepEqual(wrongRole.visited, []);

  const drift = makeHandler(splitEnvironment, false);
  assert.deepEqual(await (await drift.handler(request(body))).json(), { status: "failed" });

  for (const flag of ["DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED", "DEBRO_DEVELOPMENT_TRADING_ENABLED"]) {
    const enabled = makeHandler({ ...splitEnvironment, [flag]: "true" }, true);
    assert.deepEqual(await (await enabled.handler(request(body))).json(), { status: "capability-mismatch" });
    assert.deepEqual(enabled.visited, []);
  }
});
