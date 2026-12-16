import assert from "node:assert/strict";
import test from "node:test";
import { getI18n, catalogs, validateCatalog } from "../lib/i18n/index.mts";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import {
  createInvestmentQuoteReader, createLatestInvestmentRequest, exactInputRequest, freshInvestmentQuote,
  investmentBalance, investmentOperationState, investmentTermsChanged, parseInvestmentInput, readInvestmentQuote, type PreviewRequest,
} from "../lib/transactions/investment-preview.mts";
import { investmentUiToRawAtoms, minimumScaledUi, rawAtomsToScaledUi } from "../lib/xstocks/mint-amounts.mts";

const time = Date.parse("2026-12-02T12:00:00.000Z");
const iso = (delta: number) => new Date(time + delta).toISOString();
const asset = verifiedAssets.find(row => row.assetId === "aaplx")!;
const usdc = walletNetworks.mainnet.usdcMint;
const request = { asset, direction: "buy", input: { inputAtoms: "12345678" } } as const;
const evidence = { ...asset, cluster: "mainnet", scaled: true, multiplier: 1.25, validUntil: time + 5_000,
  clock: { unixTimestamp: BigInt(time / 1000), slot: BigInt(100), observedAt: time, validUntil: time + 5_000 },
} as const;

const cash = (unscaled: string) => ({ unit: "native-usdc", unscaled, scaledUi: null });
const stock = (unscaled: string, scaledUi: string) => ({ unit: "xstock", unscaled, scaledUi });
const buyBody = {
  assetId: asset.assetId, network: "solana-mainnet", direction: "buy", inputMint: usdc, outputMint: asset.mint,
  inputAtoms: "12345678", outputAtoms: "25000000", minimumOutputAtoms: "24000000", eligibleForExecution: false,
  retrievedAt: iso(0), displayAsOf: iso(0), expiresAt: null, displayFreshUntil: iso(15_000),
  displayAmounts: { input: cash("12.345678"), output: stock("0.25", "0.3125"), minimumOutput: stock("0.24", "0.3"),
    scaledUiEvidence: { verifiedUntil: iso(5_000) } },
  fees: { bps: 10, gasless: true, signatureLamports: "0" },
};

test("parses ExactIn investment and sell quantities at full supported precision", () => {
  for (const [input, atoms] of [["12.345678", "12345678"], [".000001", "1"], ["00010.000", "10000000"],
    ["18446744073709.551615", "18446744073709551615"]]) {
    assert.deepEqual(parseInvestmentInput(input, "buy"), { kind: "valid", input: { inputAtoms: atoms } });
  }
  for (const input of ["0", "-1", "+1", "NaN", "1e3", "1,000", "0.0000001", "18446744073709.551616"]) {
    assert.equal(parseInvestmentInput(input, "buy").kind, "invalid");
  }
  assert.equal(parseInvestmentInput("", "buy").kind, "empty");
  assert.deepEqual(parseInvestmentInput(".123456789", "sell"), { kind: "valid", input: { inputQuantity: "0.123456789" } });
  assert.equal(parseInvestmentInput("0.0000000000000000001", "sell").kind, "invalid");
});

test("uses exact sell sizing, preserving the B1 display convention and conservative minimums", () => {
  assert.equal(investmentUiToRawAtoms("0.29", { ...evidence, multiplier: 1, decimals: 2 }, time), "29");
  assert.equal(investmentUiToRawAtoms("0.045", { ...evidence, multiplier: 1.5, decimals: 2 }, time), "3");
  assert.equal(investmentUiToRawAtoms("0.04499999", { ...evidence, multiplier: 1.5, decimals: 2 }, time), "2");
  assert.equal(minimumScaledUi("100", { ...evidence, multiplier: 0.99, decimals: 2 }, time), "0.98");
  assert.throws(() => investmentUiToRawAtoms("0.1", evidence, evidence.validUntil));
});

test("percentages require fresh network, mint and selected wallet evidence; Max retains raw balance", () => {
  const available = { cluster: "mainnet", wallet: "selected", verifiedAt: time, validUntil: time + 5000,
    availableAtoms: "10000003", mint: usdc } as const;
  assert.equal(investmentBalance(asset, "buy", "selected", undefined, time), null);
  assert.equal(investmentBalance(asset, "buy", "another", available, time), null);
  assert.equal(investmentBalance(asset, "buy", "selected", { ...available, cluster: "devnet" }, time), null);
  assert.equal(investmentBalance(asset, "buy", "selected", available, time + 5000), null);
  assert.equal(investmentBalance(asset, "buy", "selected", available, time - 1), null);
  assert.deepEqual(investmentBalance(asset, "buy", "selected", available, time)?.portion(25), { text: "2.5", inputAtoms: "2500000" });
  const holding = { ...available, mint: asset.mint, availableAtoms: "3", mintEvidence: { ...evidence, multiplier: 0.5 } };
  const held = investmentBalance(asset, "sell", "selected", holding, time);
  assert.equal(held?.portion(25), null);
  assert.deepEqual(held?.portion(100), { text: "0.00000001", inputAtoms: "3" });
  assert.equal(investmentUiToRawAtoms(rawAtomsToScaledUi("3", holding.mintEvidence, time), holding.mintEvidence, time), "2");
  assert.equal(investmentBalance(asset, "sell", "selected", { ...holding, mintEvidence: undefined }, time), null);
  assert.equal(investmentBalance(asset, "sell", "selected", { ...holding, mint: usdc }, time), null);
  assert.equal(investmentBalance(asset, "sell", "selected", { ...holding, mintEvidence: { ...evidence, validUntil: time } }, time), null);
});

test("binds quotes to the exact request and calculates effective price from scaled quantities", () => {
  const buy = readInvestmentQuote(buyBody, request);
  assert.deepEqual([buy.input, buy.output, buy.minimum, buy.price], ["12.345678", "0.3125", "0.3", "39.5061696"]);
  assert.equal("fees" in buy, false);
  assert.equal(buy.tradingRate, "0.001");
  assert.equal(readInvestmentQuote({ ...buyBody, fees: { bps: 0, gasless: true } }, request).tradingRate, null);
  assert.deepEqual(exactInputRequest(request, buy).input, request.input);
  const sell = { ...buyBody, direction: "sell", inputMint: asset.mint, outputMint: usdc,
    requestedInputQuantity: "0.3125", inputAtoms: "25000000", outputAtoms: "12345678", minimumOutputAtoms: "12345000",
    displayAmounts: { ...buyBody.displayAmounts, input: buyBody.displayAmounts.output,
      output: buyBody.displayAmounts.input, minimumOutput: cash("12.345") } };
  const sellRequest: PreviewRequest = { asset, direction: "sell", input: { inputQuantity: "0.3125" } };
  assert.equal(readInvestmentQuote(sell, sellRequest).price, buy.price);
  assert.deepEqual(exactInputRequest(sellRequest, readInvestmentQuote(sell, sellRequest)).input, { inputAtoms: "25000000" });
  for (const response of [
    { ...buyBody, assetId: "spyx" }, { ...buyBody, direction: "sell" }, { ...buyBody, network: "devnet" },
    { ...buyBody, inputAtoms: "12345679" }, { ...buyBody, eligibleForExecution: true },
    { ...buyBody, displayAmounts: { ...buyBody.displayAmounts, scaledUiEvidence: null } },
    { ...buyBody, displayAmounts: { ...buyBody.displayAmounts, minimumOutput: stock("0.24", "0.32") } },
  ]) assert.throws(() => readInvestmentQuote(response, request));
  assert.throws(() => readInvestmentQuote({ ...sell, requestedInputQuantity: "0.3" }, sellRequest));
});

test("expires on either clock and compares material terms independently of freshness", () => {
  const quote = readInvestmentQuote(buyBody, request);
  assert.equal(freshInvestmentQuote(quote, time + 4999), true);
  assert.equal(freshInvestmentQuote(quote, time + 5000), false);
  assert.equal(freshInvestmentQuote({ ...quote, mintUntil: time + 30_000 }, time + 15000), false);
  assert.equal(investmentTermsChanged(quote, { ...quote, quoteUntil: time + 60_000 }), false);
  for (const change of [{ input: "13" }, { output: "0.4" }, { minimum: "0.2" }, { price: "1" }, { tradingRate: "0.002" }, { outputAtoms: "25000001" }]) {
    assert.equal(investmentTermsChanged(quote, { ...quote, ...change }), true);
  }
});

test("suppresses out-of-order results even when fetch ignores cancellation", async () => {
  const responses: ((response: Response) => void)[] = [];
  const signals: AbortSignal[] = [];
  const read = createInvestmentQuoteReader((_url, init) => {
    signals.push(init!.signal!);
    return new Promise(resolve => responses.push(resolve));
  }, () => time);
  const pending = createLatestInvestmentRequest(read);
  const first = pending.run(request);
  const second = pending.run(request);
  assert.equal(signals[0].aborted, true);
  responses[1](Response.json(buyBody));
  assert.ok("quote" in (await second)!);
  responses[0](Response.json(buyBody));
  assert.equal(await first, null);
  const cancelled = pending.run(request);
  pending.cancel();
  responses[2](Response.json(buyBody));
  assert.equal(await cancelled, null);
});

test("superseding a recovery cancels the delayed retry and retains the new amount", async () => {
  const seen: string[] = [];
  const quotes = createLatestInvestmentRequest(async ({ input }: PreviewRequest) => {
    const atoms = "inputAtoms" in input ? input.inputAtoms! : "";
    seen.push(atoms);
    if (atoms === request.input.inputAtoms) return { issue: "orderUnavailable" as const, retryAfterMs: 1000 };
    return { quote: { ...readInvestmentQuote(buyBody, request), inputAtoms: atoms } };
  });
  const old = quotes.run(request, true);
  await Promise.resolve();
  const changed = await quotes.run({ ...request, input: { inputAtoms: "5000000" } }, true);
  assert.ok(changed && "quote" in changed && changed.quote?.inputAtoms === "5000000");
  assert.equal(await old, null);
  assert.deepEqual(seen, [request.input.inputAtoms, "5000000"]);
});

test("automatic recovery stops after one retry or when the provider deadline is too far away", async () => {
  for (const [delay, automatic, expected] of [[100, true, 2], [90_000, true, 1], [100, false, 1]] as const) {
    let calls = 0;
    const quotes = createLatestInvestmentRequest(async () => {
      calls++;
      return { issue: "rateLimited" as const, retryAfterMs: delay };
    });
    assert.equal((await quotes.run(request, automatic))?.issue, "rateLimited");
    assert.equal(calls, expected);
  }
});

test("createLatestInvestmentRequest keeps one request in flight and drops superseded results", async () => {
  const started: string[] = [];
  const finishes: ((result: { issue: "orderUnavailable" }) => void)[] = [];
  const quotes = createLatestInvestmentRequest<PreviewRequest, { issue: "orderUnavailable" }>(async ({ input }) => {
    started.push("inputAtoms" in input ? input.inputAtoms! : "quantity");
    return new Promise(resolve => { finishes.push(resolve); });
  });
  const first = quotes.run({ ...request, input: { inputAtoms: "1000000" } });
  await Promise.resolve();
  const second = quotes.run({ ...request, input: { inputAtoms: "2000000" } });
  await Promise.resolve();
  // The superseded read is cancelled and the new amount is the only live one.
  assert.deepEqual(started, ["1000000", "2000000"]);
  finishes[1]({ issue: "orderUnavailable" });
  assert.equal((await second)?.issue, "orderUnavailable");
  finishes[0]({ issue: "orderUnavailable" });
  assert.equal(await first, null);
});

test("handles rate limiting, provider errors, missing auth and invalid responses without retry", async () => {
  let now = time, calls = 0;
  const responses = [new Response(null, { status: 429 }), new Response(null, { status: 503 }),
    new Response(null, { status: 401 }), new Response(null, { status: 422 }), Response.json({})];
  const read = createInvestmentQuoteReader(async () => responses[calls++], () => now);
  const signal = new AbortController().signal;
  assert.deepEqual(await read(request, signal), { issue: "rateLimited" });
  now += 59_999;
  assert.deepEqual(await read(request, signal), { issue: "rateLimited" });
  assert.equal(calls, 1);
  now++;
  for (const issue of ["providerFailure", "sessionExpired", "orderUnavailable", "quoteUnavailable"]) {
    assert.deepEqual(await read(request, signal), { issue });
  }
  assert.equal(calls, 5);
});

test("investment messages and exact decimal formatting work through existing localization", () => {
  for (const [locale, catalog] of Object.entries(catalogs)) assert.deepEqual(validateCatalog(catalog, locale), []);
  assert.equal(getI18n().decimal("18446744073709.551615", { maximumFractionDigits: 6 }), "18,446,744,073,709.551615");
  assert.equal(getI18n().decimal("0.00000001", { maximumFractionDigits: 8 }), "0.00000001");
});

test("a slow browser clock or response does not extend either server deadline", async () => {
  const delayed = createInvestmentQuoteReader(async () => {
    clock += 5_000;
    return Response.json(buyBody);
  }, () => clock);
  let clock = time - 60_000;
  assert.deepEqual(await delayed(request, new AbortController().signal), { issue: "expired", retryAfterMs: 250 });
});


test("maps pending and completed orders only from durable journal states", () => {
  const { t } = getI18n();
  const pending = investmentOperationState("pending");
  assert.equal(t(pending.title), "Order pending");
  assert.ok(pending.detail);
  assert.equal(t(pending.detail), "We're confirming your order. No further action is needed.");
  assert.equal(t(investmentOperationState("finalized").title), "Order completed");
  assert.equal(t(investmentOperationState("failed").title), "Order unsuccessful");
  assert.equal(t(investmentOperationState("expired").title), "Price expired");
});
