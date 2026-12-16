import assert from "node:assert/strict";
import { test } from "node:test";
import { createJupiterCoordinator, jupiterGetDeadlineMs, localJupiterQuota } from "../lib/transactions/jupiter-request-coordinator.mts";
import { createJupiterOptionalGet } from "../lib/market-data/jupiter-optional-get.mts";
import { createJupiterMarketAdapters } from "../lib/market-data/jupiter/adapter.mts";
import { readJupiterReferenceCosts } from "../lib/market-data/jupiter/reference-costs.mts";
import type { JupiterPrice } from "../lib/market-data/jupiter/records.mts";
import type { MarketObservation } from "../lib/market-data/observation-cache.mts";
import { exactJupiterIndicativeValue } from "../lib/market-data/jupiter/valuation.mts";
import { verifiedCatalog } from "../lib/market-data/verified-catalog.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { SOL_FEE_MINT } from "../lib/transactions/jupiter-economics.mts";
import { settledJupiterCost } from "../lib/transactions/settled-cost-reference.mts";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";
import { readMintAmountEvidence, readMintClock } from "../lib/xstocks/mint-amounts.mts";

const epoch = Date.parse("2026-12-16T18:00:00Z");
const apple = verifiedCatalog.find(row => row.assetId === "aaplx")!;
const nvidia = verifiedCatalog.find(row => row.assetId === "nvdax")!;
const spy = verifiedCatalog.find(row => row.assetId === "spyx")!;
const usdcMint = walletNetworks.mainnet.usdcMint;
const decimals = new Map(verifiedCatalog.map(row => [row.mint, row.decimals]));
const programs = new Map(verifiedCatalog.map(row => [row.mint, row.tokenProgram]));
decimals.set(SOL_FEE_MINT, 9).set(usdcMint, 6);
programs.set(SOL_FEE_MINT, tokenPrograms[0]).set(usdcMint, tokenPrograms[0]);

function mintPrice(mint: string, overrides: Record<string, unknown> = {}) {
  return { usdPrice: 150, blockId: 300, decimals: decimals.get(mint),
    createdAt: "2026-01-01T00:00:00Z", liquidity: 1000, priceChange24h: 0, ...overrides };
}

function token(mint: string, overrides: Record<string, unknown> = {}) {
  return { id: mint, name: "Fixture stock token", symbol: "TESTx", icon: null,
    decimals: decimals.get(mint), tokenProgram: programs.get(mint), updatedAt: "2026-12-16T17:00:00Z",
    mcap: 100, fdv: 200, liquidity: 300, stats24h: { numBuys: 0, numSells: 2, numTraders: 2 },
    ...overrides };
}

type Batch = { route: string; mints: string[] };
function fixture(response: (batch: Batch, signal: AbortSignal) => Response | Promise<Response>, realClock = false) {
  const calls: Batch[] = [];
  let clock = epoch;
  const now = realClock ? Date.now : () => clock;
  const admittedGet = createJupiterOptionalGet({
    coordinator: createJupiterCoordinator(localJupiterQuota(now), 30),
    now, delay: async ms => { clock += ms; }, jitter: () => 0,
    fetcher: async (input, options) => {
      const url = new URL(String(input));
      assert.equal(url.origin, "https://api.jup.ag");
      assert.equal(options?.method, "GET");
      assert.equal(options?.redirect, "error");
      assert.equal(options?.cache, "no-store");
      assert.equal(new Headers(options?.headers).get("x-api-key"), "offline-only");
      const isPrice = url.pathname === "/price/v3";
      assert.equal(url.pathname, isPrice ? "/price/v3" : "/tokens/v2/search");
      assert.deepEqual([...url.searchParams.keys()], [isPrice ? "ids" : "query"]);
      const mints = url.searchParams.get(isPrice ? "ids" : "query")!.split(",");
      assert.ok(mints.length <= (isPrice ? 50 : 100));
      assert.ok(mints.every(mint => decimals.has(mint)));
      assert.deepEqual(mints, [...new Set(mints)].sort());
      const batch = { route: url.pathname, mints };
      calls.push(batch);
      return response(batch, options!.signal!);
    },
  });
  const adapter = createJupiterMarketAdapters({
    get: (url, signal, parse) => admittedGet(url, { "x-api-key": "offline-only" }, signal, parse), now,
  });
  return { adapter, calls, forward: (milliseconds: number) => { clock += milliseconds; }, now };
}

function fixturePriceBasis({ value }: MarketObservation<JupiterPrice>) {
  return { kind: "raw" as const, identity: value.identity, blockId: 300,
    observedAt: epoch - 1_000, validUntil: epoch + 120_000 };
}

test("reference costs share the full-catalog cache and repeated presentation calls never refresh prices", async () => {
  const { adapter, calls, now } = fixture(({ mints }) => Response.json(Object.fromEntries(mints.map(mint =>
    [mint, mintPrice(mint, { usdPrice: mint === usdcMint ? 0.75 : 212.345 })]))));
  const roster = [...verifiedCatalog.map(row => row.mint), SOL_FEE_MINT, usdcMint];
  await adapter.price(roster);
  const result = await readJupiterReferenceCosts({ price: adapter.price, basisForPrice: fixturePriceBasis, now });
  assert.equal(result.provider, "jupiter-price-v3");
  assert.equal(result.sol?.usdPrice, "212.345");
  assert.equal(result.usdc?.usdPrice, "0.75");
  assert.equal(result.sol?.observedAt, epoch - 1_000);
  assert.equal(result.sol?.validUntil, epoch + 60_000);
  assert.equal(calls.length, 3);
  const settled = Object.freeze({ input: "1.000001", output: "0.00875023", nativeCosts: "0.001" });
  for (const amount of ["0.0001", "0.001", "0.005", settled.nativeCosts]) {
    assert.ok(settledJupiterCost(amount, result, now()).usdc);
  }
  assert.equal(calls.length, 3);
  assert.deepEqual(settled, { input: "1.000001", output: "0.00875023", nativeCosts: "0.001" });
});

test("reference costs withhold missing, stale, and unproved observations and obey Jupiter cooldown", async () => {
  const { adapter, calls, forward, now } = fixture(() => calls.length === 1
    ? Response.json({ [SOL_FEE_MINT]: mintPrice(SOL_FEE_MINT) })
    : new Response(null, { status: 429, headers: { "Retry-After": "15" } }));
  const read = (basisForPrice: Parameters<typeof readJupiterReferenceCosts>[0]["basisForPrice"]) =>
    readJupiterReferenceCosts({ price: adapter.price, basisForPrice, now });
  const unavailable = { provider: "jupiter-price-v3", sol: null, usdc: null };
  assert.deepEqual(await read(() => null), unavailable);
  assert.deepEqual(await read(observation => ({ ...fixturePriceBasis(observation), blockId: 301 })), unavailable);
  assert.deepEqual(await read(observation => ({ ...fixturePriceBasis(observation), observedAt: epoch - 120_000 })), unavailable);
  assert.deepEqual(await read(observation => ({ ...fixturePriceBasis(observation), observedAt: epoch + 1 })), unavailable);
  assert.deepEqual(await read(observation => ({
    ...fixturePriceBasis(observation), kind: "scaled", multiplier: 1.5,
  })), unavailable);
  assert.deepEqual(await read(observation => ({
    ...fixturePriceBasis(observation), identity: { ...observation.value.identity, cluster: "devnet" },
  })), unavailable);
  const partial = await read(fixturePriceBasis);
  assert.equal(partial.sol?.usdPrice, "150");
  assert.equal(partial.usdc, null);
  assert.equal(calls.length, 1);
  forward(60_000);
  assert.deepEqual(await read(fixturePriceBasis), unavailable);
  assert.deepEqual(await read(fixturePriceBasis), unavailable);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => [...call.mints].sort()), Array.from({ length: 2 }, () =>
    [SOL_FEE_MINT, usdcMint].sort()));
});

test("cold full reads use three Price and two shared Tokens batches, with zero warm additions", async () => {
  const { adapter, calls } = fixture(({ route, mints }) => Response.json(route === "/price/v3"
    ? Object.fromEntries(mints.map(mint => [mint, mintPrice(mint)])) : mints.map(mint => token(mint))));
  const roster = [...verifiedCatalog.map(row => row.mint), SOL_FEE_MINT, usdcMint];
  const [prices, metadata, stats, detail] = await Promise.all([
    adapter.price([...roster, roster[0]]), adapter.metadata(roster), adapter.statistics(roster),
    adapter.price([roster[0], "AAPLx", walletNetworks.devnet.usdcMint]),
  ]);
  assert.deepEqual(prices.map(row => row.mint), roster);
  assert.equal(metadata.length, 110);
  assert.equal(stats.length, 110);
  assert.ok([...prices, ...metadata, ...stats].every(row => row.status === "fresh"));
  assert.deepEqual(detail.slice(1), ["AAPLx", walletNetworks.devnet.usdcMint].map(mint =>
    ({ mint, status: "unavailable", reason: "unverified-mint" })));
  assert.deepEqual(calls.filter(x => x.route === "/price/v3").map(x => x.mints.length).sort(), [10, 50, 50]);
  assert.deepEqual(calls.filter(x => x.route === "/tokens/v2/search").map(x => x.mints.length).sort((a, b) => a - b), [10, 100]);
  await Promise.all([adapter.price([apple.mint]), adapter.metadata([apple.mint]), adapter.statistics([apple.mint])]);
  assert.equal(calls.length, 5);
});

test("Price projection preserves exact decimals and nulls, isolates duplicate or malformed rows and never borrows a mint", async () => {
  const appleKey = JSON.stringify(apple.mint);
  const nvidiaKey = JSON.stringify(nvidia.mint);
  const spyKey = JSON.stringify(spy.mint);
  const appleRow = JSON.stringify(mintPrice(apple.mint, { blockId: null, priceChange24h: null }))
    .replace('"usdPrice":150', '"usdPrice":5.000000000000000001e-1');
  const nvidiaRow = JSON.stringify(mintPrice(nvidia.mint));
  const spyRow = JSON.stringify(mintPrice(spy.mint, { decimals: 255, usdPrice: "25" }));
  const { adapter } = fixture(() => new Response(`{${appleKey}:${appleRow},${nvidiaKey}:${nvidiaRow},${spyKey}:${spyRow},${nvidiaKey}:${nvidiaRow}}`));
  const [valid, duplicate, invalid, omitted] = await adapter.price([apple.mint, nvidia.mint, spy.mint, usdcMint]);
  assert.equal(valid.status, "fresh");
  if (valid.status !== "fresh") assert.fail();
  assert.equal(valid.observation.value.usdPrice, "5.000000000000000001e-1");
  assert.equal(valid.observation.value.blockId, null);
  assert.equal(valid.observation.value.change24hPercent, null);
  assert.equal(valid.observation.value.priceBasis, "unverified");
  assert.equal(valid.observation.retrievedAt, epoch);
  assert.equal(valid.observation.observedAt, null);
  assert.equal(valid.observation.partial, true);
  assert.equal(duplicate.status, "unavailable");
  assert.equal(invalid.status, "unavailable");
  assert.equal(omitted.status, "unavailable");
  if (omitted.status === "unavailable") assert.equal(omitted.reason, "omitted");
});

test("Price invalid values and wrong identity do not negative-cache failures", async () => {
  let attempt = 0;
  const wrong = [0, -1, "5", null, "overflow", "wrong program"];
  const { adapter, calls } = fixture(() => {
    const row = wrong[attempt++];
    if (row === "overflow") return new Response(`{"${apple.mint}":${JSON.stringify(mintPrice(apple.mint)).replace('"usdPrice":150', '"usdPrice":1e309')}}`);
    const fields = row === "wrong program" ? { tokenProgram: tokenPrograms[0] } : { usdPrice: row };
    return Response.json({ [apple.mint]: mintPrice(apple.mint, row === undefined ? {} : fields) });
  });
  for (let index = 0; index < wrong.length; index++) {
    const [result] = await adapter.price([apple.mint]);
    assert.deepEqual(result, { mint: apple.mint, status: "unavailable", reason: "provider" });
  }
  assert.equal((await adapter.price([apple.mint]))[0].status, "fresh");
  assert.equal(calls.length, wrong.length + 1);
});

test("Tokens provides only verified exact-mint metadata and supported units; malformed and duplicate rows stay unavailable", async () => {
  const { adapter, calls } = fixture(() => Response.json([
    token(apple.mint, { icon: "https://user:pw@example.com/private", stats24h: { numBuys: 0, buyVolume: 50 },
      priceBlockId: 300, usdPrice: 150, circSupply: 323, totalSupply: 325, id: apple.mint }),
    token(nvidia.mint), token(nvidia.mint, { symbol: "DUP" }),
    token(spy.mint, { tokenProgram: tokenPrograms[0], decimals: 7 }),
    token(usdcMint, { decimals: 5 }), token(SOL_FEE_MINT), null,
  ]));
  const requested = [apple.mint, nvidia.mint, spy.mint, usdcMint, verifiedCatalog.find(row => row.assetId === "tslax")!.mint];
  const [metadata, stats] = await Promise.all([adapter.metadata(requested), adapter.statistics(requested)]);
  assert.equal(calls.length, 1);
  assert.ok(metadata.slice(1).every(row => row.status === "unavailable" && row.reason === "provider"));
  assert.ok(stats.slice(1).every(row => row.status === "unavailable" && row.reason === "provider"));
  const [meta] = metadata, [stat] = stats;
  assert.equal(meta.status, "fresh");
  assert.equal(stat.status, "fresh");
  if (meta.status !== "fresh" || stat.status !== "fresh") assert.fail();
  assert.equal(meta.observation.value.recordUpdatedAt, Date.parse("2026-12-16T17:00:00Z"));
  assert.equal(meta.observation.observedAt, null);
  assert.equal(meta.observation.value.iconUrl, null);
  assert.equal(meta.observation.partial, true);
  assert.equal(stat.observation.value.numBuys24h, 0);
  assert.equal(stat.observation.value.numSells24h, null);
  assert.equal(stat.observation.value.tokenMarketCapUsd, 100);
  assert.equal(stat.observation.partial, true);
  assert.ok(!/buyVolume|circSupply|totalSupply|usdPrice/u.test(JSON.stringify(stat.observation.value)));
});

test("Tokens omission expiry remains anchored to the shared receipt and 5m stats refresh leaves metadata warm", async () => {
  let include = false;
  const { adapter, forward, calls } = fixture(({ mints }) => Response.json(include ? mints.map(mint => token(mint)) : []));
  const [missing] = await adapter.statistics([apple.mint]);
  assert.equal(missing.status, "unavailable");
  if (missing.status === "unavailable") assert.equal(missing.reason, "omitted");
  forward(50_000);
  await adapter.metadata([apple.mint]);
  assert.equal(calls.length, 1);
  include = true;
  forward(10_000);
  const [meta] = await adapter.metadata([apple.mint]);
  assert.equal(meta.status, "fresh");
  assert.equal(calls.length, 2);
  forward(300_000);
  const [stats] = await adapter.statistics([apple.mint]);
  assert.equal(stats.status, "fresh");
  const [cachedMeta] = await adapter.metadata([apple.mint]);
  assert.deepEqual(cachedMeta, meta);
  assert.equal(calls.length, 3);
});

test("observations go stale and older Price block and Tokens record references cannot replace them", async () => {
  let older = false;
  const { adapter, forward } = fixture(({ route }) => Response.json(route === "/price/v3"
    ? { [apple.mint]: mintPrice(apple.mint, older ? { blockId: 299, usdPrice: 1 } : {}) }
    : [token(apple.mint, older ? { updatedAt: "2026-12-16T16:00:00Z", mcap: 1 } : {})]));
  await Promise.all([adapter.price([apple.mint]), adapter.statistics([apple.mint])]);
  forward(300_000);
  older = true;
  const [[price], [stat]] = await Promise.all([adapter.price([apple.mint]), adapter.statistics([apple.mint])]);
  assert.equal(price.status, "stale");
  assert.equal(stat.status, "stale");
  if (price.status !== "stale" || stat.status !== "stale") assert.fail();
  assert.equal(price.observation.value.usdPrice, "150");
  assert.equal(stat.observation.value.tokenMarketCapUsd, 100);
  forward(600_000);
  assert.equal((await adapter.price([apple.mint]))[0].status, "unavailable");
});

test("malformed envelope and oversized body are unavailable; 503 retries once and 429 is not retried", async () => {
  let status = 503;
  const { adapter, calls } = fixture(() => {
    if (status !== 200) return new Response(null, { status });
    return new Response("[]");
  });
  assert.equal((await adapter.price([apple.mint]))[0].status, "unavailable");
  assert.equal(calls.length, 2);
  status = 200;
  assert.equal((await adapter.price([apple.mint]))[0].status, "unavailable");
  assert.equal(calls.length, 3);
  status = 429;
  assert.equal((await adapter.price([apple.mint]))[0].status, "unavailable");
  assert.equal(calls.length, 4);
  assert.equal((await adapter.price([apple.mint]))[0].status, "unavailable");
  assert.equal(calls.length, 4);

  const oversized = fixture(() => new Response(" ".repeat(1_048_577)));
  assert.equal((await oversized.adapter.price([apple.mint]))[0].status, "unavailable");
  assert.equal(oversized.calls.length, 1);
});

test("deadline aborts the provider call without retry and caller abort suppresses cache write", async () => {
  let providerSignal: AbortSignal | undefined;
  const timed = fixture((_, signal) => {
    providerSignal = signal;
    return new Promise(() => undefined);
  }, true);
  // The native timeout does not keep Node's loop alive on its own.
  const keepAlive = setTimeout(() => {}, jupiterGetDeadlineMs + 200);
  try {
    assert.equal((await timed.adapter.price([apple.mint]))[0].status, "unavailable");
    assert.equal(providerSignal?.aborted, true);
    assert.equal(timed.calls.length, 1);
  } finally {
    clearTimeout(keepAlive);
  }

  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let complete!: (response: Response) => void;
  const controlled = fixture(() => new Promise<Response>(resolve => { complete = resolve; start(); }));
  const caller = new AbortController();
  const first = controlled.adapter.price([apple.mint], caller.signal);
  await started;
  caller.abort();
  await assert.rejects(first, { name: "AbortError" });
  complete(Response.json({ [apple.mint]: mintPrice(apple.mint) }));
  const retry = controlled.adapter.price([apple.mint]);
  await new Promise(resolve => setImmediate(resolve));
  complete(Response.json({ [apple.mint]: mintPrice(apple.mint) }));
  assert.equal((await retry)[0].status, "fresh");
  assert.equal(controlled.calls.length, 2);
});

function scaledEvidence(multiplier: string, next: string, effectiveAt: number, time: number) {
  const clock = readMintClock({
    owner: "Sysvar1111111111111111111111111111111111111", executable: false,
    data: { parsed: { type: "clock", info: { slot: "301", unixTimestamp: Math.floor(time / 1000) } } },
  }, BigInt(301), time);
  return readMintAmountEvidence({
    owner: apple.tokenProgram, executable: false, data: { program: "spl-token-2022", space: 300,
      parsed: { type: "mint", info: { isInitialized: true, decimals: apple.decimals, extensions: [{
        extension: "scaledUiAmountConfig", state: { multiplier, newMultiplier: next, newMultiplierEffectiveTimestamp: effectiveAt / 1000 },
      }] } } },
  }, { mint: apple.mint, cluster: "mainnet", tokenProgram: apple.tokenProgram, decimals: apple.decimals }, clock);
}

test("valuation requires proved compatible units and preserves exact decimal value through multiplier activation", async () => {
  const { adapter } = fixture(() => new Response(`{"${apple.mint}":${JSON.stringify(mintPrice(apple.mint)).replace('"usdPrice":150', '"usdPrice":1.000000000000000001e2')}}`));
  const [result] = await adapter.price([apple.mint]);
  if (result.status !== "fresh") assert.fail();
  const effectiveAt = epoch + 1_000;
  const atoms = String(BigInt(10) ** BigInt(apple.decimals));
  const evidence = scaledEvidence("1.5", "2.5", effectiveAt, epoch);
  const args = { price: result.observation, atoms, quantityEvidence: evidence, now: epoch };
  assert.equal(exactJupiterIndicativeValue({ ...args, basis: null }), null);
  const proof = { identity: result.observation.value.identity, blockId: 300, observedAt: epoch - 30_000, validUntil: epoch + 60_000 };
  const raw = exactJupiterIndicativeValue({ ...args, basis: { ...proof, kind: "raw" } })!;
  const scaled = exactJupiterIndicativeValue({ ...args, basis: { ...proof, kind: "scaled", multiplier: 1.5 } })!;
  assert.equal(raw.numerator * BigInt("10000000000000000"), raw.denominator * BigInt("1000000000000000001"));
  assert.equal(scaled.numerator * raw.denominator * BigInt(2), scaled.denominator * raw.numerator * BigInt(3));
  assert.equal(exactJupiterIndicativeValue({ ...args, now: effectiveAt, basis: { ...proof, kind: "raw" } }), null);
  const after = scaledEvidence("1.5", "2.5", effectiveAt, effectiveAt);
  assert.equal(exactJupiterIndicativeValue({
    ...args, quantityEvidence: after, now: effectiveAt, basis: { ...proof, kind: "scaled", multiplier: 1.5 },
  }), null);
  assert.equal(exactJupiterIndicativeValue({
    ...args, quantityEvidence: { ...evidence, cluster: "devnet" }, basis: { ...proof, kind: "raw" },
  }), null);
  assert.equal(exactJupiterIndicativeValue({ ...args, basis: { ...proof, blockId: 301, kind: "raw" } }), null);
  assert.equal(exactJupiterIndicativeValue({
    ...args, basis: { ...proof, kind: "raw", identity: { ...proof.identity, mint: nvidia.mint } },
  }), null);
  assert.equal(exactJupiterIndicativeValue({
    ...args, basis: { ...proof, kind: "raw", identity: { ...proof.identity, cluster: "devnet" } },
  }), null);
  assert.equal(exactJupiterIndicativeValue({ ...args, basis: { ...proof, validUntil: epoch, kind: "raw" } }), null);
});
