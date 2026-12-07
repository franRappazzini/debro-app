import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { createJupiterQuoteLoader } from "../lib/transactions/jupiter-quote.mts";
import { createJupiterQuoteTransport } from "../lib/transactions/jupiter-quote-transport.mts";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";
import type { MintAmountEvidence } from "../lib/xstocks/mint-amounts.mts";
import { createXStockQuoteHandler, indicativeQuoteDisplayAge, parseXStockQuoteRequest } from "../lib/transactions/xstocks-quote.mts";

const now = Date.parse("2026-12-02T17:43:24.483Z");
const usdc = walletNetworks.mainnet.usdcMint;
const apple = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
const buy = { inputMint: usdc, outputMint: apple, inputAtoms: "10000000" };
const sell = { inputMint: apple, outputMint: usdc, inputAtoms: "1000000" };

// Selected fields from the live Metis and JupiterZ observations. IDs and RFQ
// internals are omitted or replaced by synthetic values.
const metis = {
  mode: "ultra",
  inputMint: usdc,
  outputMint: apple,
  inAmount: "10000000",
  outAmount: "2829663",
  otherAmountThreshold: "2829663",
  swapMode: "ExactIn",
  slippageBps: 0,
  priceImpact: -0.1767504572040624,
  priceImpactPct: "-0.001767504572040624",
  router: "metis",
  feeMint: usdc,
  feeBps: 10,
  platformFee: { feeMint: usdc, feeBps: 10 },
  signatureFeeLamports: 0,
  prioritizationFeeLamports: 0,
  rentFeeLamports: 0,
  signatureFeePayer: null,
  prioritizationFeePayer: null,
  rentFeePayer: null,
  gasless: false,
  transaction: null,
  taker: null,
  requestId: "fixture-order",
};
const rfq = {
  ...metis, inputMint: apple, outputMint: usdc, inAmount: "1000000", outAmount: "3525582",
  otherAmountThreshold: "3525582", router: "jupiterz", priceImpact: -0.06126844639508146,
  priceImpactPct: "-0.0006126844639508146", gasless: true, quoteId: "fixture-rfq", maker: "fixture-market-maker",
};

function loader(fetcher: typeof fetch, apiKey: () => string | undefined = () => "fixture-key") {
  return createJupiterQuoteLoader(createJupiterQuoteTransport({ fetcher, apiKey }), () => now);
}
const request = (query = "assetId=aaplx&direction=buy&inputAtoms=10000000", init?: RequestInit) =>
  new Request("http://localhost/api/trading/quote?" + query, init);
const identity = { userId: "fixture-user", sessionId: "fixture-session", expiresAt: now / 1000 + 60 };
const verify = async (token?: string) => token === "valid" ? identity : null;

test("live transport sends only GET /order, omits wallet and router options, and preserves raw atoms", async () => {
  const inputAtoms = "18446744073709551615";
  const transport = createJupiterQuoteTransport({
    apiKey: () => "fixture-key",
    fetcher: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin + url.pathname, "https://api.jup.ag/swap/v2/order");
      assert.equal(url.hash, "");
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        inputMint: usdc, outputMint: apple, amount: inputAtoms, swapMode: "ExactIn", maxSupportedTransactionVersion: "0",
      });
      assert.equal(init?.method, "GET");
      assert.equal(init?.body, undefined);
      assert.equal(init?.redirect, "error");
      assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init?.headers).get("x-api-key"), "fixture-key");
      return Response.json(metis);
    },
  });
  const extra = { ...buy, inputAtoms, path: "/swap/v2/execute", method: "POST", taker: apple, excludeRouters: "jupiterz" };
  assert.equal((await transport(extra)).kind, "response");
});

test("normalizes real Metis and JupiterZ shapes without exporting trade or routing internals", async () => {
  const result = await loader(async () => Response.json(metis))(buy);
  assert.deepEqual(result, { kind: "quote", quote: {
    ...buy, outputAtoms: "2829663", minimumOutputAtoms: "2829663", router: "metis", slippageBps: 0,
    priceImpactPercent: -0.1767504572040624, retrievedAt: new Date(now).toISOString(), expiresAt: null,
    fees: { mint: usdc, bps: 10, platformFee: { mint: usdc, bps: 10, atoms: null },
      signatureLamports: "0", prioritizationLamports: "0", rentLamports: "0", gasless: false },
    eligibleForExecution: false,
  } });
  const reverse = await loader(async () => Response.json(rfq))(sell);
  assert.equal(reverse.kind, "quote");
  if (reverse.kind !== "quote") return;
  assert.equal(reverse.quote.router, "jupiterz");
  assert.equal(reverse.quote.inputAtoms, sell.inputAtoms);
  assert.equal(reverse.quote.fees.gasless, true);
  assert.equal(reverse.quote.expiresAt, null);
  assert.ok(!JSON.stringify(reverse).includes("fixture-"));
});

test("keeps all four supported router labels and optional expiry and fee amount", async () => {
  const amount = "9007199254740993";
  const expireAt = "2026-12-02T17:43:29.123456Z";
  for (const router of ["metis", "jupiterz", "dflow", "okx"]) {
    const raw = { ...metis, router, expireAt, inAmount: amount, outAmount: amount, otherAmountThreshold: amount,
      platformFee: { ...metis.platformFee, amount }, rentFeeLamports: undefined };
    const result = await loader(async () => Response.json(raw))({ ...buy, inputAtoms: amount });
    assert.equal(result.kind, "quote");
    if (result.kind !== "quote") continue;
    assert.equal(result.quote.router, router);
    assert.equal(result.quote.expiresAt, "2026-12-02T17:43:29.123Z");
    assert.equal(result.quote.outputAtoms, amount);
    assert.equal(result.quote.fees.platformFee?.atoms, amount);
    assert.equal(result.quote.fees.rentLamports, null);
  }
});

test("rejects altered pairs and quantities, unsupported versions, invalid economics and any transaction bytes", async () => {
  for (const fields of [
    { inputMint: walletNetworks.devnet.usdcMint }, { outputMint: usdc }, { inAmount: 10000000 },
    { inAmount: "10000001" }, { swapMode: "ExactOut" }, { transaction: "unsigned-packet" },
    { transaction: undefined }, { transaction: "" }, { transactionVersion: 1 }, { taker: apple },
    { outAmount: "0", otherAmountThreshold: "0" }, { otherAmountThreshold: "2829662" },
    { otherAmountThreshold: "2829664" }, { router: ["metis"] }, { priceImpact: "0.1" },
    { feeMint: walletNetworks.devnet.usdcMint }, { platformFee: { feeMint: apple, feeBps: 11 } },
    { referralAccount: usdc }, { expireAt: "2026-02-30T17:43:29Z" },
  ]) {
    const load = loader(async () => Response.json({ ...metis, ...fields }));
    assert.equal((await load(buy)).kind, "malformed-response", JSON.stringify(fields));
  }
  assert.equal((await loader(async () => Response.json({ ...metis, expireAt: new Date(now).toISOString() }))(buy)).kind, "expired");
});

test("maps provider failure, upstream limits and no-route responses without returning raw errors", async () => {
  for (const [response, kind] of [
    [Response.json({ error: "No routes found" }, { status: 400 }), "no-route"],
    [Response.json({ transaction: null, error: "No route found" }), "no-route"],
    [Response.json({ transaction: "", errorCode: 1 }), "malformed-response"],
    [Response.json({ error: "provider-internal" }, { status: 400 }), "provider-failure"],
    [new Response("provider-internal", { status: 429 }), "rate-limited"],
    [new Response("provider-internal", { status: 503 }), "provider-failure"],
    [new Response("invalid-json"), "malformed-response"],
    [Response.json([]), "malformed-response"],
  ] as const) {
    assert.equal((await loader(async () => response)(buy)).kind, kind);
  }
  assert.equal((await loader(async () => { throw new Error("network-failure"); })(buy)).kind, "provider-failure");
});

test("rejects oversized declared and streamed JSON bodies and cancels both streams", async () => {
  for (const headers of [{ "content-length": "131073" }, undefined]) {
    let cancelled = false;
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(131073)); },
      cancel() { cancelled = true; },
    });
    const result = await loader(async () => new Response(body, { headers }))(buy);
    assert.equal(result.kind, "malformed-response");
    assert.equal(cancelled, true);
  }
});

test("transport deadline also applies while reading the response body", { timeout: 8_000 }, async () => {
  const load = loader(async (_input, init) => {
    const signal = init?.signal;
    assert.ok(signal);
    return new Response(new ReadableStream({
      async pull(controller) {
        try {
          await delay(10_000, undefined, { signal });
        } catch (error) {
          controller.error(error);
        }
      },
    }));
  });
  assert.equal((await load(buy)).kind, "timeout");
});

test("server resolves only exact Mainnet registry pairs and canonical positive u64 atoms", () => {
  assert.deepEqual(parseXStockQuoteRequest(new URLSearchParams("assetId=aaplx&direction=buy&inputAtoms=10000000")),
    { assetId: "aaplx", direction: "buy", ...buy });
  assert.deepEqual(parseXStockQuoteRequest(new URLSearchParams("assetId=aaplx&direction=sell&inputAtoms=1000000")),
    { assetId: "aaplx", direction: "sell", ...sell });
  const query = (assetId: string, amount: string) => new URLSearchParams({ assetId, direction: "buy", inputAtoms: amount });
  for (const assetId of ["not-an-xstock", "AAPLx", apple, "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc", walletNetworks.devnet.usdcMint, usdc]) {
    assert.throws(() => parseXStockQuoteRequest(query(assetId, "1")));
  }
  for (const amount of ["0", "00", "01", "-1", "1.25", "1e6", "18446744073709551616", " 1", ""]) {
    assert.throws(() => parseXStockQuoteRequest(query("aaplx", amount)));
  }
  assert.equal(parseXStockQuoteRequest(query("aaplx", "18446744073709551615")).inputAtoms, "18446744073709551615");
});

test("handler verifies identity and strict query before talking to Jupiter", async () => {
  let calls = 0;
  const load = loader(async () => { calls++; return Response.json(metis); });
  const handle = createXStockQuoteHandler({ verify, load, now: () => now });
  assert.equal((await handle(request())).status, 401);
  for (const authorization of ["Bearer malformed", "malformed"]) {
    assert.equal((await handle(request(undefined, { headers: { authorization } }), "valid")).status, 401);
  }
  assert.equal((await handle(request(undefined, { method: "HEAD" }), "valid")).status, 405);
  for (const query of [
    "assetId=aaplx&direction=bad&inputAtoms=1",
    "assetId=aaplx&direction=buy&inputAtoms=1&assetId=spyx",
    "assetId=aaplx&direction=buy&inputAtoms=1&network=devnet",
    "assetId=aaplx&direction=buy&inputMint=arbitrary",
    "assetId=unknown&direction=buy&inputAtoms=1",
  ]) assert.equal((await handle(request(query), "valid")).status, 400);
  assert.equal(calls, 0);
  for (const response of [
    await handle(request(), "valid"),
    await handle(request(undefined, { headers: { authorization: "Bearer valid" } })),
  ]) {
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control")!, /private, no-store/u);
    assert.equal(response.headers.get("vary"), "Cookie, Authorization");
    const body = await response.json();
    assert.deepEqual([body.network, body.assetId, body.direction], ["solana-mainnet", "aaplx", "buy"]);
    assert.equal(body.transaction, undefined);
  }
});

test("handler rate-limits the verified user across session changes and rechecks expiration", async () => {
  let calls = 0;
  let time = now;
  const load = loader(async () => { calls++; return Response.json(metis); });
  // Reuse the production limiter with its real clock. Only auth time is injected.
  const handle = createXStockQuoteHandler({
    verify: async sessionId => ({ ...identity, sessionId: sessionId ?? "", userId: sessionId === "other" ? "other" : identity.userId }),
    load,
    now: () => time,
  });
  for (let i = 0; i < 12; i++) assert.equal((await handle(request(), "session-1")).status, 200);
  assert.equal((await handle(request(), "session-2")).status, 429);
  assert.equal((await handle(request(), "other")).status, 200);
  time = now + 60_000;
  assert.equal((await handle(request(), "other")).status, 401);
  assert.equal(calls, 1); // All thirteen allowed reads share the same fresh indicative quote.

  time = now;
  const expiresDuringQuote = createXStockQuoteHandler({ verify, now: () => time, load: async (params) => {
    time = now + 60_000;
    return load(params);
  } });
  assert.equal((await expiresDuringQuote(request(), "valid")).status, 401);
});

test("handler returns a controlled private 503 when the key is missing and skips the network", async () => {
  let called = false;
  const load = loader(async () => { called = true; throw new Error("unexpected-fetch"); }, () => "  ");
  const response = await createXStockQuoteHandler({ verify, load, now: () => now })(request(), "valid");
  assert.equal(response.status, 503);
  assert.match(response.headers.get("cache-control")!, /private, no-store/u);
  assert.deepEqual(await response.json(), { error: "quote_service_unavailable" });
  assert.equal(called, false);
});

test("quote handler presents native USDC and scaled xStock units without changing raw or fee fields", async () => {
  const buyHandler = createXStockQuoteHandler({
    verify, load: loader(async () => Response.json(metis)), now: () => now, displayAgeMs: indicativeQuoteDisplayAge(""), readMints: async () => quoteMintEvidence(),
  });
  const response = await buyHandler(request(), "valid");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.inputAtoms, "10000000");
  assert.equal(body.outputAtoms, "2829663");
  assert.equal(body.minimumOutputAtoms, "2829663");
  assert.deepEqual(body.displayAmounts.input, { unit: "native-usdc", unscaled: "10", scaledUi: null });
  assert.deepEqual(body.displayAmounts.output, { unit: "xstock", unscaled: "0.02829663", scaledUi: "0.02840422" });
  assert.deepEqual(body.displayAmounts.minimumOutput, body.displayAmounts.output);
  assert.equal(body.fees.platformFee.atoms, null);
  assert.equal(body.fees.signatureLamports, "0");
  assert.equal(body.fees.gasless, false);
  assert.equal(body.slippageBps, 0);
  assert.equal(body.expiresAt, null);
  assert.equal(body.displayFreshUntil, new Date(now + 15_000).toISOString());
  assert.equal(body.eligibleForExecution, false);

  const providerExpiry = new Date(now + 40_000).toISOString();
  const sellHandler = createXStockQuoteHandler({ verify, now: () => now, readMints: async () => quoteMintEvidence(),
    load: loader(async () => Response.json({ ...rfq, expireAt: providerExpiry, signatureFeeLamports: undefined })) });
  const sold = await (await sellHandler(request("assetId=aaplx&direction=sell&inputAtoms=1000000"), "valid")).json();
  assert.deepEqual(sold.displayAmounts.input, { unit: "xstock", unscaled: "0.01", scaledUi: "0.01003802" });
  assert.deepEqual(sold.displayAmounts.output, { unit: "native-usdc", unscaled: "3.525582", scaledUi: null });
  assert.equal(sold.fees.signatureLamports, null);
  assert.equal(sold.fees.gasless, true);
  assert.equal(sold.expiresAt, providerExpiry);
  assert.equal(sold.displayFreshUntil, providerExpiry);
});

test("missing, stale or mismatched mint evidence withholds scaled display and retains raw quote", async () => {
  for (const readMints of [
    async () => { throw new Error("RPC unavailable"); },
    async () => quoteMintEvidence({ validUntil: now }),
    async () => quoteMintEvidence({ cluster: "devnet" }),
    async () => quoteMintEvidence({ mint: walletNetworks.devnet.usdcMint }),
  ] satisfies Array<() => Promise<ReturnType<typeof quoteMintEvidence>>>) {
    const handle = createXStockQuoteHandler({ verify, load: loader(async () => Response.json(metis)), now: () => now, readMints });
    const response = await handle(request(), "valid");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.outputAtoms, "2829663");
    assert.equal(body.displayAmounts.output.unscaled, "0.02829663");
    assert.equal(body.displayAmounts.output.scaledUi, null);
    assert.equal(body.displayAmounts.scaledUiEvidence, null);
  }
});

test("indicative quote age can be configured and expired display windows are withheld", async () => {
  for (const raw of ["0", "4999", "60001", "1e4", "120000", "bad"]) assert.equal(indicativeQuoteDisplayAge(raw), 15_000);
  assert.equal(indicativeQuoteDisplayAge("5000"), 5_000);
  assert.equal(indicativeQuoteDisplayAge("60000"), 60_000);
  const handle = createXStockQuoteHandler({
    verify, load: loader(async () => Response.json(metis)), now: () => now + 5_000, displayAgeMs: 5_000,
  });
  assert.equal((await handle(request(), "valid")).status, 422);
});

function quoteMintEvidence(overrides: Partial<MintAmountEvidence> = {}) {
  const clock = { observedAt: now, unixTimestamp: BigInt(Math.floor(now / 1000)), slot: BigInt(476661293), validUntil: now + 30_000 };
  const identity = { cluster: "mainnet", clock, validUntil: clock.validUntil } as const;
  return {
    usdc: { ...identity, mint: usdc, decimals: 6, tokenProgram: walletNetworks.mainnet.usdcProgram, scaled: false, multiplier: 1 },
    xstock: { ...identity, mint: apple, decimals: 8, tokenProgram: tokenPrograms[1], scaled: true,
      multiplier: 1.0038023030588032, ...overrides },
  };
}

test("sell quantity is authenticated, converted with the same fresh mint evidence and sent as exact input", async () => {
  let calls = 0;
  const query = "assetId=aaplx&direction=sell&inputQuantity=0.010038023030588032";
  const handle = createXStockQuoteHandler({ verify, now: () => now, readMints: async () => quoteMintEvidence(),
    load: async params => {
      calls++;
      assert.equal(params.inputAtoms, "999999");
      return loader(async () => Response.json({ ...rfq, inAmount: params.inputAtoms }))(params);
    } });
  assert.equal((await handle(request(query))).status, 401);
  for (const invalid of [
    "assetId=aaplx&direction=buy&inputQuantity=1",
    "assetId=aaplx&direction=sell&inputQuantity=0",
    "assetId=aaplx&direction=sell&inputQuantity=-1",
    "assetId=aaplx&direction=sell&inputQuantity=1&inputAtoms=100",
    "assetId=aaplx&direction=sell&inputQuantity=0.000000000000000001",
  ]) assert.equal((await handle(request(invalid), "valid")).status, 400);
  assert.equal(calls, 0);
  const response = await handle(request(query), "valid");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.requestedInputQuantity, "0.010038023030588032");
  assert.equal(body.eligibleForExecution, false);
  assert.equal(body.inputAtoms, "999999");
  assert.equal(calls, 1);
});

test("the sell conversion fails closed if mint evidence is unavailable or expires before display", async () => {
  const query = request("assetId=aaplx&direction=sell&inputQuantity=0.1");
  const unavailable = createXStockQuoteHandler({ verify, now: () => now,
    readMints: async () => quoteMintEvidence({ cluster: "devnet" }),
    load: async () => assert.fail("must not request an uncoupled quote"),
  });
  assert.equal((await unavailable(query, "valid")).status, 503);

  let time = now;
  const expired = createXStockQuoteHandler({ verify, now: () => time,
    readMints: async () => quoteMintEvidence({ validUntil: now + 100 }),
    load: async params => {
      const result = await loader(async () => Response.json({ ...rfq, inAmount: params.inputAtoms }))(params);
      time += 100;
      return result;
    },
  });
  assert.equal((await expired(query, "valid")).status, 503);
});


test("indicative custom slippage is exact, validated and isolated from automatic quotes", async () => {
  const params = new URLSearchParams("assetId=aaplx&direction=buy&inputAtoms=1000000&slippageBps=125");
  assert.deepEqual(parseXStockQuoteRequest(params).slippage, { mode: "custom", bps: 125 });
  for (const value of ["0", "501", "1.5", "", "no"]) {
    params.set("slippageBps", value);
    assert.throws(() => parseXStockQuoteRequest(params));
  }
});

test("custom indicative quotes reach Jupiter and cannot reuse an Auto cache entry", async () => {
  const tolerances: (string | null)[] = [];
  const loader = createJupiterQuoteLoader(createJupiterQuoteTransport({ apiKey: () => "fixture",
    fetcher: async input => {
      const bps = new URL(String(input)).searchParams.get("slippageBps");
      tolerances.push(bps);
      return Response.json({ ...metis, slippageBps: bps === null ? 0 : Number(bps) });
    } }), () => now);
  assert.equal((await loader(buy)).kind, "quote");
  assert.equal((await loader(buy, undefined, false, { slippageBps: 125 })).kind, "quote");
  assert.equal((await loader(buy, undefined, false, { slippageBps: 125 })).kind, "quote");
  assert.deepEqual(tolerances, [null, "125"]);
  const altered = createJupiterQuoteLoader(createJupiterQuoteTransport({ apiKey: () => "fixture",
    fetcher: async () => Response.json(metis) }), () => now);
  assert.equal((await altered(buy, undefined, false, { slippageBps: 125 })).kind, "malformed-response");
});
