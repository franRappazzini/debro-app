import assert from "node:assert/strict";
import test from "node:test";
import { catalogEnvironment, createCatalogClient, endpoints, freshMs, staleMs, parseAsset, parseMint, tokenPrograms } from "../lib/xstocks/catalog.mts";
import { createDevnetMintVerifier, devnetGenesis } from "../lib/xstocks/devnet.mts";

const mint = "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc";
function asset(symbol = "WYNNp", address = mint) {
  return { symbol, name: "WYNN RESORTS LTD", description: "Issuer description", isin: "US9831341071", logo: "https://xstocks-metadata.dev.backed.fi/logos/tokens/WYNNp.png",
    isTradingHalted: false, underlying: { symbol: "WYNN", isin: "US9831341071", type: "Equity", exchange: { abbreviation: "NASDAQ" } },
    deployments: [{ network: "Solana", address, chainId: null, stablecoins: [{ decimals: 6, solanaTokenProgram: "Token2022Program" }] }] };
}
function account(decimals: unknown = 8, owner: string = tokenPrograms[1]) {
  return { owner, executable: false, data: { program: owner === tokenPrograms[0] ? "spl-token" : "spl-token-2022", space: owner === tokenPrograms[0] ? 82 : 686, parsed: { type: "mint", info: { isInitialized: true, decimals } } } };
}
const verified = { decimals: 8, tokenProgram: tokenPrograms[1] };
const page = (nodes: unknown[], currentPage = 0, hasNextPage = false) => Response.json({ nodes, page: { currentPage, hasNextPage } });

test("maps official metadata without borrowing settlement decimals/program or indicative prices", () => {
  const parsed = parseAsset({ ...asset(), quote: 100, underlyingSymbol: "DEPRECATED" });
  assert.equal(parsed.id, "wynnp"); assert.equal(parsed.underlying, "WYNN"); assert.equal(parsed.type, "stock");
  assert.equal(parsed.decimals, null); assert.equal(parsed.tokenProgram, null); assert.equal(parsed.priceUsd, null);
  assert.equal(parsed.verification, "unavailable");
  assert.equal(parseAsset({ ...asset(), underlying: null, logo: "javascript:alert(1)" }).logo, null);
  assert.equal(parseAsset({ ...asset(), underlying: null }).type, null);
  assert.throws(() => parseAsset({ ...asset(), isTradingHalted: "false" }));
  assert.throws(() => parseAsset({ ...asset(), symbol: "../escape" }));
});

test("does not guess missing, ambiguous, malformed or non-Solana deployments", () => {
  for (const deployments of [[], [{ network: "Ethereum", address: mint }], [...asset().deployments, ...asset().deployments],
    [{ network: "Solana", address: mint, chainId: 1 }], [{ network: "Solana", address: "bad-mint" }]]) {
    assert.equal(parseAsset({ ...asset(), deployments }).mint, null);
  }
});

test("accepts initialized mint accounts only from the two token programs", () => {
  assert.deepEqual(parseMint(account()), verified);
  assert.deepEqual(parseMint({ ...account(), data: { ...account().data, space: BigInt(686) } }), verified);
  assert.deepEqual(parseMint(account(9, tokenPrograms[0])), { decimals: 9, tokenProgram: tokenPrograms[0] });
  for (const value of [null, {}, account(-1), account(256), account(1.5), account("8"), account(8, "unknown-program"),
    { ...account(), executable: true }, { ...account(), data: { ...account().data, space: 81 } },
    { ...account(), data: { ...account().data, program: "spl-token" } },
    { ...account(), data: { ...account().data, parsed: { type: "account", info: { decimals: 8, isInitialized: true } } } },
    { ...account(), data: { ...account().data, parsed: { type: "mint", info: { decimals: 8, isInitialized: false } } } }]) assert.equal(parseMint(value), null);
});

test("fetches all zero-indexed pages and verifies the exact official mint; never requests prices or Mainnet", async () => {
  const urls: string[] = [];
  const get = createCatalogClient({ environment: "development", fetcher: async (url, options) => {
    urls.push(String(url)); assert.equal(options?.redirect, "error"); assert.equal(options?.cache, "no-store");
    return urls.length === 1 ? page([asset()], 0, true) : page([asset("OTHERp", "bad-mint")], 1);
  }, verifyMints: async mints => { assert.deepEqual(mints, [mint]); return [verified]; } });
  const result = await get();
  assert.equal(result.status, "fresh"); assert.equal(result.cluster, "devnet");
  assert.equal(result.assets[0].decimals, 8); assert.equal(result.assets[0].verification, "verified");
  assert.equal(result.assets[1].verification, "unavailable");
  assert.deepEqual(urls, [0, 1].map(p => `${endpoints.development}/public/assets?network=Solana&page=${p}&pageSize=100`));
});

test("deduplicates concurrent refreshes, throttles errors and expires stale data", async () => {
  let now = 1_000, calls = 0, failing = false;
  const get = createCatalogClient({ environment: "stage", now: () => now, fetcher: async () => { calls++; if (failing) throw new Error("upstream"); return page([asset()]); }, verifyMints: async () => [verified] });
  const [a, b] = await Promise.all([get(), get()]); assert.deepEqual(a, b); assert.equal(calls, 1);
  now += freshMs; failing = true;
  const stale = await get(); assert.equal(stale.status, "stale"); assert.equal(stale.fetchedAt, 1_000);
  await get(); assert.equal(calls, 2);
  now = 1_000 + staleMs + 1;
  assert.deepEqual((await get()).assets, []); assert.equal((await get()).status, "error");
  failing = false; now += 30_001;
  assert.equal((await get()).status, "fresh");
});

test("rejects API errors, malformed/inconsistent pages, conflicting asset identities/mints and verification errors atomically", async () => {
  for (const fetcher of [async () => new Response("upstream secret", { status: 429 }), async () => new Response("not json"),
    async () => page([asset()], 1), async () => page([], 0, true), async () => page([asset(), asset("WYNNp", "bad-mint")]),
    async () => page([asset(), asset("OTHERp")]), async () => Response.json({ nodes: [], page: { currentPage: 0 } }),
    async () => page([{ ...asset(), name: null }])]) {
    let verified = false;
    const get = createCatalogClient({ environment: "development", fetcher, verifyMints: async () => { verified = true; return []; } });
    assert.equal((await get()).status, "error"); assert.equal(verified, false);
  }
  for (const verifyMints of [async () => [], async () => { throw new Error("wrong cluster"); }]) {
    const get = createCatalogClient({ environment: "development", fetcher: async () => page([asset()]), verifyMints });
    assert.equal((await get()).status, "error");
  }
});

test("Stage overlapping pages are deduplicated without changing URL or dropping distinct assets", async () => {
  const urls: string[] = [];
  const get = createCatalogClient({ environment: "stage", fetcher: async url => {
    urls.push(String(url));
    const index = urls.length - 1;
    if (index === 0) return page([asset()], 0, true);
    if (index === 1) return page([asset(), asset("OTHERp", "invalid-address")], 1, true);
    return page([asset(), asset("OTHERp", "invalid-address")], 2, false);
  }, verifyMints: async mints => {
    assert.deepEqual(mints, [mint]);
    return [verified];
  } });
  const result = await get();
  assert.equal(result.status, "fresh");
  assert.deepEqual(result.assets.map(a => a.ticker), ["WYNNp", "OTHERp"]);
  assert.equal(result.assets[0].verification, "verified");
  assert.equal(result.assets[1].verification, "unavailable");
  assert.deepEqual(urls, [0, 1, 2].map(index =>
    `${endpoints.stage}/public/assets?network=Solana&page=${index}&pageSize=100`));
});

test("optional owner-confirmed indicative USD quotes never contaminate verification or fail the catalog", async () => {
  const get = createCatalogClient({ environment: "stage",
    fetcher: async () => page([asset(), asset("OTHERp", "invalid-address")]),
    verifyMints: async () => [verified],
    loadPrices: async assets => { assert.equal(assets.length, 2); return [123.45, 999]; },
  });
  const result = await get();
  assert.equal(result.status, "fresh");
  assert.equal(result.assets[0].priceUsd, 123.45);
  assert.equal(result.assets[0].change, null);
  assert.equal(result.assets[1].priceUsd, null);
  const invalid = createCatalogClient({ environment: "stage",
    fetcher: async () => page([asset()]), verifyMints: async () => [verified],
    loadPrices: async () => { throw new Error("price endpoint unavailable"); },
  });
  const fallback = await invalid();
  assert.equal(fallback.status, "fresh");
  assert.equal(fallback.assets[0].priceUsd, null);
});

test("bounds catalog pagination", async () => {
  let calls = 0;
  const get = createCatalogClient({ environment: "development", fetcher: async () => page([asset(`TEST${calls}`, `bad${calls}`)], calls++, true), verifyMints: async () => [] });
  assert.equal((await get()).status, "error"); assert.equal(calls, 50);
});

test("checks RPC genesis before reading any mint, rejects incomplete results and preserves batch ordering", async () => {
  const makeRpc = (genesis: string, read: (mints: readonly string[]) => unknown) => ({
    getGenesisHash: () => ({ send: async () => genesis }),
    getMultipleAccounts: (mints: readonly string[], config: unknown) => ({ send: async () => {
      assert.deepEqual(config, { encoding: "jsonParsed", commitment: "finalized" }); return read(mints);
    } }),
  }) as unknown as Parameters<typeof createDevnetMintVerifier>[0];
  await assert.rejects(createDevnetMintVerifier(makeRpc("mainnet-genesis", () => { assert.fail("must not read Mainnet"); }))([mint]));
  await assert.rejects(createDevnetMintVerifier(makeRpc(devnetGenesis, () => ({ value: [] })))([mint]));
  let batches = 0;
  const result = await createDevnetMintVerifier(makeRpc(devnetGenesis, mints => {
    batches++; return { value: mints.map((_, index) => index === 0 ? account() : null) };
  }))(Array.from({ length: 101 }, () => mint));
  assert.equal(batches, 2); assert.equal(result.length, 101); assert.deepEqual(result[0], verified); assert.equal(result[1], null); assert.deepEqual(result[100], verified);
});

test("Owner-selected default is Stage on Devnet and unknown/Mainnet configuration fails closed", () => {
  assert.equal(catalogEnvironment(undefined), "stage");
  assert.equal(catalogEnvironment("stage"), "stage");
  assert.equal(catalogEnvironment("development"), "development");
  for (const value of ["", "production", "mainnet", "staging", "https://api.xstocks.fi"]) assert.throws(() => catalogEnvironment(value));
});
