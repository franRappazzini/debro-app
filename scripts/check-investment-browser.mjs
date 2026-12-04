// Run against the synthetic app from scripts/serve-discover-fixture.mjs.
// Use the authenticated synthetic Orca page after setting its fixture cookie.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, mkdirSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { getBase58Decoder } from "@solana/kit";
import { createCompatibilityPacket } from "../lib/transactions/privy-compatibility.mts";
import { decodeV0Transaction } from "../lib/transactions/wire.mts";

const page = process.argv[2];
assert.ok(page, "Pass the synthetic Orca page ID");
const orca = process.env.ORCA_CLI_COMMAND || "orca";
const origin = "http://127.0.0.1:3199";
const canary = process.argv.includes("--canary");
const execution = process.argv.includes("--execution");
const signing = process.argv.includes("--signing");
assert.ok(!signing || canary && !execution, "Use --canary --signing with the isolated signing fixture server");
const directory = process.env.DEBRO_BROWSER_EVIDENCE_DIR ?? "docs/evidence/jupiter-spot-quotes/" + (canary ? "c3.2" : "c2");
const asset = verifiedAssets.find(row => row.assetId === "aaplx");
const usdc = walletNetworks.mainnet.usdcMint;

function run(command, args = []) {
  const result = JSON.parse(execFileSync(orca, [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  assert.ok(result.ok, result.error?.code);
  return result.result;
}
function evaluate(expression) {
  return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result);
}
function act(source) {
  run("eval", ["--expression", source]);
}
async function until(expression) {
  for (let count = 0; count < 140; count++) {
    if (evaluate(expression)) return;
    await pause(120);
  }
  assert.fail("Timed out: " + expression);
}
function button(label) {
  return `[...document.querySelectorAll('.ds-ticket button')].find(button => button.textContent.trim() === ${JSON.stringify(label)})`;
}
function click(label) {
  act(`${button(label)}.click()`);
}
function fill(amount) {
  act(`(() => {
    const input = document.querySelector(".ds-ticket input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(amount)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}
function capture(name) {
  copyFileSync(run("screenshot").path, `${directory}/${name}.png`);
}
function layoutFits() {
  assert.equal(evaluate("document.documentElement.scrollWidth > innerWidth"), false);
  assert.equal(evaluate("document.querySelector('.ds-ticket').scrollWidth > document.querySelector('.ds-ticket').clientWidth"), false);
}
function quoteFixture(asset, usdc, canary, execution, signingPacket, recovering = false) {
  function decimalAmount(atoms, decimals) {
    const digits = String(atoms).padStart(decimals + 1, "0");
    return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`.replace(/\.?0+$/u, "");
  }
  const nativeFetch = window.fetch.bind(window);
  const fixture = { calls: [], sdkCalls: [], duration: 30_000, outputDelta: BigInt(0), failureStatus: null, ...signingPacket };
  window.investmentFixture = fixture;
  const wallet = fixture.wallet ?? "11111111111111111111111111111111"; // Synthetic browser display data.
  const operationId = "00000000-0000-4000-8000-000000000003";
  if (recovering) fixture.operation = { operationId, status: "expired", expiredUnsubmitted: true, canResumeSigning: false };
  const validFor = 60_000;
  window.fetch = (input, options) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (canary && url.pathname === "/api/portfolio") {
      const now = Date.now();
      if (recovering) return Promise.resolve(Response.json({ cluster: "mainnet", walletCount: 0, positions: [],
        status: "fresh", fundsStatus: "disabled", fetchedAt: now }));
      const evidence = { cluster: "mainnet", wallet, verifiedAt: now, validUntil: now + validFor };
      const scale = { cluster: "mainnet", mint: asset.mint, tokenProgram: asset.tokenProgram, decimals: asset.decimals,
        scaled: true, multiplier: 1.003802, validUntil: now + validFor,
        clock: { slot: "200", unixTimestamp: String(Math.floor(now / 1000)), observedAt: now, validUntil: now + validFor } };
      return Promise.resolve(Response.json({ cluster: "mainnet", walletCount: 1, associatedWallets: [wallet], positions: [],
        fundsStatus: "fresh", status: "fresh", fetchedAt: now,
        walletBalances: [{ address: wallet, solLamports: "0", usdcTotalAtoms: "22000000", usdcAvailableAtoms: "20000000" }],
        investmentBalances: { assetId: asset.assetId, planningAvailable: true, confirmationAvailable: Boolean(signingPacket || execution),
          buy: { ...evidence, mint: usdc, availableAtoms: "20000000" },
          sell: { ...evidence, mint: asset.mint, availableAtoms: "2962123", mintEvidence: scale } },
      }));
    }
    if (url.pathname === "/api/assets/market-data") {
      const now = Date.now();
      return Promise.resolve(Response.json({ retrievedAt: now, assets: [{
        ...asset, network: "solana-mainnet", imageUrl: "/demo-assets/apple.png", indicativePriceUsd: "351.27",
        change24hPercent: "0.45", priceScope: "individual_xstock", availability: "available", freshness: "fresh",
        metadataRetrievedAt: now, priceRetrievedAt: now, statisticsRetrievedAt: now,
        volume24hUsd: "451200", marketCapUsd: "39482000", liquidityUsd: "274000", fullyDilutedValuationUsd: "39482000",
        eligibleForValuation: false,
      }] }));
    }
    if (!url.pathname.startsWith("/api/trading/")) return nativeFetch(input, options);
    fixture.calls.push({ query: Object.fromEntries(url.searchParams), method: options?.method ?? "GET", path: url.pathname });
    if (canary && url.pathname === "/api/trading/canary-operation") {
      const body = JSON.parse(options.body);
      Object.assign(fixture.calls.at(-1), { body });
      if (signingPacket) {
        if (body.action === "approve") {
          fixture.operation = { operationId, status: "prepared", canResumeSigning: true };
        } else if (body.action === "sign") {
          fixture.operation = { operationId, status: "signing", canResumeSigning: false };
          return Promise.resolve(Response.json({ transaction: fixture.transaction, expected: fixture.expected,
            messageCommitment: fixture.messageCommitment, expiresAt: Date.now() + (fixture.packetLifetime ?? 20_000) }));
        } else if (body.action === "submit") {
          fixture.operation = { operationId, status: "pending", uncertain: true };
        }
      }
      if (execution && body.action === "continue-authorized") {
        const presentedAt = Date.now(), expiresAt = presentedAt + 30_000;
        return Promise.resolve(Response.json({ canConfirm: true, presentedAt,
          operationId: "00000000-0000-4000-8000-000000000002", commitment: "a".repeat(64), messageCommitment: "b".repeat(64),
          execution: { kind: "investment", budget: "10", accountSetup: "0.105", networkFees: "0.00055", retainedFunds: "0.045" },
          terms: { inputAtoms: "9850000", outputAtoms: "2800000", minimumOutputAtoms: "2772000", expiresAt,
            display: { input: "9.85", output: "0.028", minimum: "0.02772", orderPrice: "351.78", tradingRate: "0.001" } } }));
      }
      if (execution && body.action === "decline") return Promise.resolve(Response.json({ status: "partial-completion" }));
      return Promise.resolve(Response.json(fixture.operation ?? { operationId: null }));
    }
    if (canary && url.pathname === "/api/trading/canary-plan") {
      const body = JSON.parse(options.body);
      Object.assign(fixture.calls.at(-1), { body });
      const presentedAt = Date.now();
      return Promise.resolve(Response.json({ classification: "funding-required", totalUsdcBudgetAtoms: body.inputAtoms,
        eligibleForExecution: false, presentedAt, alternative: null,
        terms: { router: "metis", profile: "managed-swap-v0", verification: "conditional",
          route: [{ label: "Orca Whirlpool", bps: 10_000 }], requestedSlippageBps: 50, returnedSlippageBps: 50,
          simulatedOutputAtoms: null, observedAt: presentedAt,
          nativeCosts: { signature: { payer: "taker", lamports: "5000" }, priority: { payer: "taker", lamports: "2366" },
            setup: { payer: "taker", lamports: "1559560" }, requiredLamports: "2217166" },
          fundingRouter: "jupiterz",
          investmentUsdcAtoms: "9850000", expectedOutputAtoms: "2800000", minimumOutputAtoms: "2800000",
          quantityScale: { numerator: "1", denominator: "100000000" },
          tradingFee: { rateBps: 119, platformRateBps: null, platformAtoms: null, feeMint: usdc },
          accountSetupPayer: "taker", accountSetupUsdcAtoms: { numerator: "110000", denominator: "1" },
          additionalNetworkCostUsdcAtoms: { numerator: "0", denominator: "1" }, fundingConversionUsdcAtoms: "150000",
          fundingVerification: "simulated", fundingTradingFeeBps: 2, sponsorship: "partially-sponsored",
          residualNetworkReserveUsdcAtoms: { numerator: "45000", denominator: "1" },
          valuationSource: "simulated-funding-order", expiresAt: presentedAt + 30_000 },
        attempts: [{ router: "metis", stage: "investment", result: "rejected", route: [],
          requestedSlippageBps: null, returnedSlippageBps: 522, diagnostic: { code: "policy_slippage" } }] }));
    }
    if (canary && url.pathname === "/api/trading/investment-plan") {
      const body = JSON.parse(options.body);
      Object.assign(fixture.calls.at(-1), { body });
      if (fixture.transientPlans > 0) {
        fixture.transientPlans--;
        return Promise.resolve(Response.json({ reason: "no-supported-route", retryAfterMs: fixture.retryDelay ?? 150 }));
      }
      const buy = body.direction === "buy";
      const sequential = buy && fixture.scenario === "funding";
      const sponsored = buy && (!fixture.scenario || fixture.scenario === "sponsored");
      const atoms = BigInt(body.inputAtoms);
      const invested = sequential ? atoms - BigInt(150000) : atoms;
      const cash = decimalAmount(buy ? atoms : atoms * BigInt(3522) / BigInt(1000), 6);
      const stock = decimalAmount(buy ? invested * BigInt(284) / BigInt(1000) : invested, 8);
      const presentedAt = Date.now(), expiresAt = presentedAt + 30_000;
      return Promise.resolve(Response.json({ presentedAt, terms: {
        inputAtoms: String(invested), outputAtoms: "2800000", minimumOutputAtoms: "2700000", expiresAt,
        display: { input: buy ? decimalAmount(invested, 6) : stock, output: buy ? stock : cash,
          minimum: buy ? "0.01350" : "10.15", orderPrice: "351.58", tradingRate: "0.0116" },
        costs: { budget: cash, invested: decimalAmount(invested, 6), preparation: sequential ? "0.15" : null, total: cash,
          sponsored, additional: sponsored ? "0" : fixture.scenario === "unknown" ? null : "0.11",
          setup: sponsored ? "0" : "0.109", setupRequired: !sponsored, network: sponsored ? "0" : "0.001",
          tradingRate: "0.0116", fundingTradingRate: sequential ? "0.0002" : null,
          alternative: buy && atoms < BigInt(8500000) && !sponsored && fixture.scenario !== "unknown"
            ? { amount: "8.5", expiresAt: presentedAt + (fixture.scenario === "expired" ? -1 : 29_000) } : null },
      } }));
    }
    if (canary && url.pathname === "/api/trading/canary-review") {
      const body = JSON.parse(options.body);
      Object.assign(fixture.calls.at(-1), { body });
      if (fixture.reviewFailure) return Promise.resolve(Response.json(fixture.reviewFailure, { status: 422 }));
      if (fixture.reviewFailures?.length) {
        const { status, code, retryAfterMs, newReviewKey } = fixture.reviewFailures.shift();
        if (!status) return Promise.reject(new TypeError("fixture response lost"));
        return Promise.resolve(Response.json({ diagnostic: { code },
          ...(retryAfterMs === undefined ? {} : { recovery: { retryAfterMs, newReviewKey } }) }, { status }));
      }
      const buy = body.direction === "buy";
      const input = BigInt(body.inputAtoms);
      const cashAtoms = buy ? input : (input * BigInt(3522) / BigInt(1_000));
      const stockAtoms = buy ? input * BigInt(284) / BigInt(1000) : input;
      const cash = decimalAmount(cashAtoms, 6);
      const stock = decimalAmount(stockAtoms * BigInt(1003802) / BigInt(1_000_000), 8);
      const presentedAt = Date.now();
      const expiresAt = presentedAt + 30_000;
      return Promise.resolve(Response.json({ canConfirm: Boolean(signingPacket), operationId,
        commitment: "a".repeat(64), messageCommitment: fixture.messageCommitment,
        presentedAt, terms: { inputAtoms: String(input),
        outputAtoms: String(buy ? stockAtoms : cashAtoms), minimumOutputAtoms: String(buy ? stockAtoms : cashAtoms), expiresAt,
        display: { input: buy ? cash : stock, output: buy ? stock : cash, minimum: buy ? stock : cash,
          orderPrice: "351.42", tradingRate: "0.0116", additionalFees: "0", totalSettlement: cash } } }));
    }
    if (url.pathname !== "/api/trading/quote") return Promise.reject(new Error("Unexpected endpoint"));
    if (fixture.failureStatus) return Promise.resolve(new Response(null, { status: fixture.failureStatus }));
    const { assetId, direction, inputAtoms, inputQuantity } = Object.fromEntries(url.searchParams);
    if (assetId !== asset.assetId) return Promise.resolve(new Response(null, { status: 422 }));
    const buy = direction === "buy";
    const inputRaw = BigInt(inputAtoms ?? (inputQuantity === "0.1" ? "9962123" : "1"));
    const outputRaw = buy ? inputRaw * BigInt(284) / BigInt(1000) + fixture.outputDelta
      : inputRaw * BigInt(3522) / BigInt(1_000) + fixture.outputDelta;
    const min = outputRaw * BigInt(99) / BigInt(100);
    const cash = (atoms) => ({ unit: "native-usdc", unscaled: decimalAmount(atoms, 6), scaledUi: null });
    const stock = (atoms) => ({ unit: "xstock", unscaled: decimalAmount(atoms, 8),
      scaledUi: decimalAmount(atoms * BigInt(1003802) / BigInt(1000000), 8) });
    const now = Date.now();
    return Promise.resolve(Response.json({
      assetId, direction, inputAtoms: String(inputRaw), outputAtoms: String(outputRaw), minimumOutputAtoms: String(min),
      inputMint: buy ? usdc : asset.mint, outputMint: buy ? asset.mint : usdc, network: "solana-mainnet",
      requestedInputQuantity: inputQuantity, eligibleForExecution: false, retrievedAt: new Date(now).toISOString(), displayAsOf: new Date(now).toISOString(),
      expiresAt: null, displayFreshUntil: new Date(now + fixture.duration).toISOString(),
      displayAmounts: {
        input: buy ? cash(inputRaw) : stock(inputRaw), output: buy ? stock(outputRaw) : cash(outputRaw),
        minimumOutput: buy ? stock(min) : cash(min), scaledUiEvidence: { verifiedUntil: new Date(now + 30_000).toISOString() },
      },
      fees: { bps: buy ? 10 : null, gasless: true, signatureLamports: "0", rentLamports: "0" },
    }));
  };
}

mkdirSync(directory, { recursive: true });
let signingPacket;
if (signing) {
  const now = Date.now();
  const keys = generateKeyPairSync("ed25519");
  const wallet = getBase58Decoder().decode(keys.publicKey.export({ type: "spki", format: "der" }).subarray(-32));
  const { transaction, expected, messageCommitment } = await createCompatibilityPacket("offline-fixture", {
    userId: "did:privy:offline", sessionId: "offline-a", expiresAt: now / 1000 + 60,
  }, wallet, "three-presigned", now);
  const wire = decodeV0Transaction(transaction);
  const signed = Buffer.from(transaction, "base64");
  sign(null, wire.messageBytes, keys.privateKey).copy(signed, 1 + 64 * 2);
  signingPacket = { transaction, expected, messageCommitment, wallet, signed: signed.toString("base64") };
}
async function openTicket(recovering = false) {
  run("goto", ["--url", origin + "/assets/aaplx?network=mainnet"]);
  run("viewport", ["--width", "1440", "--height", "1000"]);
  await until("!!document.querySelector('.ds-ticket input')");
  assert.equal(evaluate("document.hidden"), false);
  act(`(${quoteFixture.toString()})(${JSON.stringify(asset)},${JSON.stringify(usdc)},${canary},${execution},${JSON.stringify(signingPacket)},${recovering})`);
  if (canary && !recovering) {
    const portfolioLink = signing ? "a[href='/portfolio']" : ".detail-activity a[href='/portfolio']";
    act(`document.querySelector(${JSON.stringify(portfolioLink)}).click()`);
    await until('location.pathname === "/portfolio" && !!document.querySelector(".portfolio-refresh")');
    act('document.querySelector(".portfolio-refresh").click()');
    await until('!document.querySelector(".portfolio-refresh").disabled');
    act('history.back()');
    await until('!!document.querySelector(".ds-ticket input") && document.querySelector(".ds-ticket__balance").textContent.includes("20.00 USDC")');
  }
}
await openTicket();
if (signing) {
  const ticket = 'document.querySelector(".ds-ticket").textContent';
  const calls = (predicate) => evaluate(`investmentFixture.calls.filter(${predicate}).map(call => call.body)`);
  const reviews = () => calls('call => call.path === "/api/trading/canary-review"');
  const writes = () => calls('call => ["approve", "sign", "submit"].includes(call.body?.action)');
  async function startReview() {
    fill("1");
    await until(`${button("Review order")}?.disabled === false`);
    click("Review order");
  }
  async function waitForReview() {
    await until(`${button("Confirm buy")}?.disabled === false`);
    assert.equal(writes().length, 0);
    assert.equal(evaluate("investmentFixture.sdkCalls.length"), 0);
  }
  act('investmentFixture.reviewFailures = [{ status: 422, code: "jupiter_no_route", retryAfterMs: 1_200 }]');
  await startReview();
  await until('investmentFixture.calls.some(call => call.path === "/api/trading/canary-review")');
  fill("");
  await pause(1_300);
  assert.equal(reviews().length, 1);
  assert.equal(evaluate(`!!${button("Confirm buy")}`), false);
  for (const failure of [
    { status: 422, code: "jupiter_no_route", retryAfterMs: 600 },
    { status: 429, code: "jupiter_rate_limited", retryAfterMs: 600 },
    {},
    { status: 422, code: "review_expired", retryAfterMs: 600, newReviewKey: true },
  ]) {
    const before = reviews().length;
    act(`investmentFixture.reviewFailures = [${JSON.stringify(failure)}]`);
    await startReview();
    await until(`investmentFixture.calls.filter(call => call.path === "/api/trading/canary-review").length > ${before}`);
    assert.match(evaluate(ticket), /Updating your investment price/u);
    await waitForReview();
    const [first, second] = reviews().slice(before);
    assert.deepEqual(first, { assetId: "aaplx", wallet: signingPacket.wallet, direction: "buy", inputAtoms: "1000000", key: first.key });
    assert.deepEqual(second, { ...first, key: second.key });
    assert.equal(first.key !== second.key, Boolean(failure.newReviewKey));
    click("Back");
  }
  act('investmentFixture.reviewFailures = [{ status: 422, code: "insufficient_balance" }]');
  const before = reviews().length;
  await startReview();
  await until(`${ticket}.includes("Insufficient")`);
  assert.equal(reviews().length, before + 1);
  assert.equal(writes().length, 0);
  for (const [mode, expected] of [
    ["rejected", "We couldn’t verify the result"],
    ["cancelled", "Wallet signing was cancelled"],
    ["hang", "The wallet request timed out"],
    ["success", "We’re checking whether your order went through"],
  ]) {
    await openTicket();
    act(`investmentFixture.sdkMode = ${JSON.stringify(mode)}; investmentFixture.packetLifetime = ${mode === "hang" ? 1_500 : 20_000}`);
    await startReview();
    await waitForReview();
    act(`{ const button = ${button("Confirm buy")}; button.click(); button.click(); }`);
    await until(`${ticket}.includes(${JSON.stringify(expected)})`);
    assert.deepEqual(evaluate("investmentFixture.sdkCalls"), [{
      packet: signingPacket.transaction, address: signingPacket.wallet, chain: "solana:mainnet", showWalletUIs: false,
    }]);
    if (mode === "hang") {
      act("investmentFixture.completeSigning()");
      await pause(250);
    }
    assert.deepEqual(writes().map(call => call.action), mode === "success" ? ["approve", "sign", "submit"] : ["approve", "sign"]);
    if (mode === "success") assert.equal(writes().at(-1).signedTransaction, signingPacket.signed);
  }
  await openTicket();
  act('investmentFixture.sdkMode = "hang"');
  await startReview();
  await waitForReview();
  click("Confirm buy");
  await until("typeof investmentFixture.completeSigning === 'function'");
  act('document.querySelector("a[href=\'/portfolio\']").click()');
  await until('location.pathname === "/portfolio" && !!document.querySelector(".portfolio-refresh") && ' +
    '[...document.querySelectorAll(".ds-ticket")].every(ticket => !ticket.getClientRects().length)');
  act("investmentFixture.completeSigning()");
  await pause(250);
  assert.deepEqual(writes().map(call => call.action), ["approve", "sign"]);
  await openTicket(true);
  await until(`${ticket}.includes("This order expired before submission. Its reservation was released.")`);
  assert.ok(calls('call => call.body?.action === "current"').some(body => body.wallet === null));
  assert.equal(evaluate(`!!${button("Resume investment")}`), false);
  assert.equal(writes().length, 0);
  assert.equal(evaluate("investmentFixture.sdkCalls.length"), 0);
  console.log("Passed: executable review recovery, exact request keys and amount, one sign-only request, SDK rejection, cancellation, timeout, late reply, validated signed bytes and disabled-execution reload.");
  process.exit(0);
}
if (execution) {
  act(`investmentFixture.operation = { operationId: "00000000-0000-4000-8000-000000000001",
    status: "finalized", stage: "funding-finalized", fundingId: "00000000-0000-4000-8000-000000000001" }`);
  await until(`!!${button("Resume investment")}`);
  click("Resume investment");
  await until(`!!${button("Confirm buy")}`);
  assert.match(evaluate('document.querySelector(".ds-ticket").textContent'), /9\.85.*Additional fees/u);
  assert.doesNotMatch(evaluate('document.querySelector(".ds-ticket").textContent'), /Jupiter|Metis|lamport/u);
  assert.equal(evaluate('investmentFixture.calls.filter(call => call.body?.action === "continue-authorized").length'), 1);
  assert.equal(evaluate('investmentFixture.calls.some(call => ["approve","sign","submit"].includes(call.body?.action))'), false);
  click("Decline purchase");
  await until('document.querySelector(".ds-ticket").textContent.includes("Any funds converted during preparation remain in your wallet.")');
  assert.equal(evaluate('investmentFixture.calls.filter(call => call.body?.action === "decline").length'), 1);
  console.log("Passed: finalized funding, exact refreshed purchase review, separate estimated costs, and partial completion after decline.");
  process.exit(0);
}
if (canary) {
  click("50%");
  await until(`!${button("Review order")}.disabled`);
  const details = label => `[...document.querySelectorAll(".ds-ticket details")].find(details => details.querySelector("summary").textContent === ${JSON.stringify(label)})`;
  const plan = details("Mainnet Preview investment plan");
  act(`${plan}.querySelector("summary").click()`);
  click("Inspect live plan");
  await until(`${plan}.textContent.includes("conditional")`);
  assert.match(evaluate(`${plan}.textContent`), /9\.85 USDC.*0\.15 USDC.*policy_slippage/u);
  assert.deepEqual(evaluate('investmentFixture.calls.findLast(call => call.path === "/api/trading/canary-plan").body'),
    { assetId: "aaplx", wallet: "11111111111111111111111111111111", inputAtoms: "10000000" });
  assert.equal(evaluate('investmentFixture.calls.some(call => call.path === "/api/trading/canary-review")'), false);
  assert.equal(evaluate(`!!${button("Confirm buy")}`), false);
  run("viewport", ["--width", "390", "--height", "844", "--mobile"]);
  layoutFits();
  act(`${plan}.querySelector("summary").scrollIntoView({ block: "start" })`);
  capture("investment-plan-mobile");
  run("viewport", ["--width", "1440", "--height", "1000"]);
  const ticketText = 'document.querySelector(".ds-ticket").textContent';
  async function reviewScenario(name, amount, image) {
    act(`investmentFixture.scenario = ${JSON.stringify(name)}`);
    fill(amount);
    await until(`!!${button("Review order")} && !${button("Review order")}.disabled`);
    click("Review order");
    await until(`!!${button("Confirm buy")}`);
    assert.equal(evaluate(`${button("Confirm buy")}.disabled`), true);
    assert.equal(evaluate('document.querySelector(".ds-ticket h2")?.textContent.includes("Review order")'), true);
    assert.equal(evaluate(`!${details("Cost details")}.open`), true);
    layoutFits();
    if (image) {
      act('document.querySelector(".ds-ticket").scrollIntoView({ block: "center" })');
      capture(image);
    }
  }
  await reviewScenario("sponsored", "4", "sponsored-buy");
  assert.match(evaluate(ticketText), /Additional feesFree.*Total USDC debit4.00 USDC/u);
  act(`${details("Cost details")}.querySelector("summary").click()`);
  assert.match(evaluate(ticketText), /Embedded Jupiter trading fee rate 1.16%/u);
  click("Back");
  await reviewScenario("existing", "5", "existing-balance-buy");
  assert.match(evaluate(ticketText), /Additional costs≈ 0.11 USDC.*Total USDC debit5.00 USDC/u);
  assert.match(evaluate(ticketText), /At an investment of 8.50 USDC/u);
  assert.equal(evaluate('getComputedStyle(document.querySelector(".ds-ticket__costNote")).fontSize'), "12px");
  assert.match(evaluate(`${details("Cost details")}.textContent`), /usually required once per asset while the account stays open/u);
  click("Back");
  run("viewport", ["--width", "390", "--height", "1060", "--mobile"]);
  await reviewScenario("funding", "6", "sequential-buy-mobile");
  assert.match(evaluate(ticketText), /Amount invested5.85 USDC.*Balance preparation0.15 USDC.*Total USDC budget6.00 USDC/u);
  assert.match(evaluate(ticketText), /This plan has two stages/u);
  click("Back");
  await reviewScenario("unknown", "5.1");
  assert.match(evaluate(ticketText), /Additional costsEstimate unavailable/u);
  assert.doesNotMatch(evaluate(ticketText), /At an investment of/u);
  click("Back");
  await reviewScenario("expired", "5.2");
  assert.doesNotMatch(evaluate(ticketText), /At an investment of/u);
  click("Back");
  const metrics = [];
  const normalPlans = () => evaluate('investmentFixture.calls.filter(call => call.path === "/api/trading/investment-plan").map(call => call.body.inputAtoms)');
  for (const amount of ["1", "5", "10"]) {
    const before = normalPlans().length;
    const began = performance.now();
    act("investmentFixture.transientPlans = 1; investmentFixture.retryDelay = 650");
    await reviewScenario("existing", amount);
    assert.deepEqual(normalPlans().slice(before), [amount + "000000", amount + "000000"]);
    metrics.push({ amount, milliseconds: Math.round(performance.now() - began), httpRequests: 2, manualRetries: 0 });
    click("Back");
  }
  let before = normalPlans().length;
  act("investmentFixture.transientPlans = 1; investmentFixture.retryDelay = 2300");
  fill("1");
  await until(`investmentFixture.calls.filter(call => call.path === "/api/trading/investment-plan").length === ${before + 1}`);
  assert.match(evaluate(ticketText), /Updating your investment price/u);
  fill("5");
  await until(`${button("Review order")}?.disabled === false`);
  await pause(2400);
  assert.deepEqual(normalPlans().slice(before), ["1000000", "5000000"]);
  before = normalPlans().length;
  act("investmentFixture.transientPlans = 2; investmentFixture.retryDelay = 150");
  fill("10");
  await until(`!!${button("Refresh price")}`);
  assert.match(evaluate(ticketText), /Order temporarily unavailable/u);
  assert.deepEqual(normalPlans().slice(before), ["10000000", "10000000"]);
  assert.equal(evaluate('document.querySelector(".ds-ticket input").value'), "10");
  click("Refresh price");
  await until(`${button("Review order")}?.disabled === false`);
  console.log("D4 normal ticket recovery browser fixtures", JSON.stringify(metrics));
  act('document.querySelector(".ds-ticket [role=radio]:last-of-type").click()');
  click("Max");
  await until(`!${button("Review order")}.disabled`);
  click("Review order");
  await until(`!!${button("Confirm sell")}`);
  assert.equal(evaluate('investmentFixture.calls.findLast(call => call.path === "/api/trading/investment-plan").body.inputAtoms'), "2962123");
  assert.equal(evaluate(`${button("Confirm sell")}.disabled`), true);
  assert.match(evaluate(ticketText), /Estimated proceeds.*Minimum proceeds.*Additional costs.*Expected USDC proceeds/u);
  act('document.querySelector(".ds-ticket").scrollIntoView({ block: "center" })');
  layoutFits();
  capture("sale-review-mobile");
  assert.equal(evaluate('investmentFixture.calls.some(call => call.path === "/api/trading/canary-review")'), false);
  console.log("Passed: normal ticket scenarios, cost disclosures, sponsored alternative and expiry, exact Sell Max, responsive layout, read-only confirmation, and protected planning diagnostics.");
  process.exit(0);
}
act('document.querySelector(".detail-identity button[aria-label=Refresh]").click()');
await until('!!document.querySelector(".ds-ticket img")');
assert.equal(evaluate('document.querySelector(".ds-ticket").textContent.includes("Mainnet Preview investment plan")'), false);
assert.equal(evaluate("document.querySelector('.ds-ticket label').textContent"), "Amount to invest");
assert.equal(evaluate("[...document.querySelectorAll('.ds-ticket .ds-chip')].every(chip => chip.disabled)"), true);
fill("-1");
await until("document.querySelector('.ds-ticket input').getAttribute('aria-invalid') === 'true'");
assert.equal(evaluate("investmentFixture.calls.length"), 0);
act(`(() => {
  const input = document.querySelector(".ds-ticket input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  for (const value of ["2", "25", "25.125"]) {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
})()`);
await until(`${button("Review order")}?.disabled === false`);
assert.equal(evaluate("investmentFixture.calls.length"), 1);
layoutFits();
click("Review order");
await until(`!!${button("Confirm buy")}`);
assert.equal(evaluate("investmentFixture.calls.length"), 2);
assert.deepEqual(evaluate("investmentFixture.calls[0].query"), evaluate("investmentFixture.calls[1].query"));
assert.equal(evaluate("document.activeElement.textContent"), "Review order");
assert.equal(evaluate(`${button("Confirm buy")}.disabled`), true);
assert.equal(evaluate("document.querySelector('.ds-ticket').textContent.match(/Fees not yet confirmed/g).length"), 1);
assert.equal(evaluate("document.querySelector('.ds-ticket').textContent.includes('0.1% Indicative rate')"), true);
assert.equal(evaluate("/Fees covered|Gas fee|Transaction|\\$0\\.00|Slippage|Swap/u.test(document.querySelector('.ds-ticket').textContent)"), false);
assert.equal(evaluate("document.querySelector('.ds-ticket').textContent.includes('Additional feesFees not yet confirmed')"), true);
assert.equal(evaluate("document.querySelector('.ds-ticket').textContent.includes('Total to payAwaiting fee confirmation')"), true);
capture("buy-review");
click("Back");
await until("document.activeElement === document.querySelector('.ds-ticket input')");
act(`${button("Buy")}.focus()`);
run("keypress", ["--key", "ArrowRight"]);
await until("document.querySelector('.ds-ticket label').textContent === 'Quantity to sell'");
assert.equal(evaluate("document.activeElement.textContent.trim()"), "Sell");
assert.equal(evaluate("document.querySelector('.ds-ticket input').value"), "");
fill("0.1");
await until(`${button("Review order")}?.disabled === false`);
assert.equal(evaluate("investmentFixture.calls[2].query.inputQuantity"), "0.1");
act("investmentFixture.duration = 5000");
click("Review order");
await until(`!!${button("Confirm sell")}`);
assert.equal(evaluate("investmentFixture.calls[3].query.inputAtoms"), "9962123");
assert.equal(evaluate(`${button("Confirm sell")}.disabled`), true);
assert.equal(evaluate("document.querySelector('.ds-ticket').textContent.includes('0.09999998')"), true);
assert.equal(evaluate("document.querySelector('.ds-ticket').textContent.includes('Requested quantity0.1 AAPLx')"), true);
capture("sell-review");
assert.equal(evaluate("investmentFixture.calls.length"), 4);
act("investmentFixture.duration = 5000; investmentFixture.outputDelta = BigInt(1000)");
await until("investmentFixture.calls.length === 5 && document.querySelector('.ds-ticket').textContent.includes('Price updated')");
assert.equal(evaluate("investmentFixture.calls[4].query.inputAtoms"), "9962123");
assert.equal(evaluate(`${button("Confirm sell")}.disabled`), true);
assert.equal(evaluate("investmentFixture.calls.every(call => call.path === '/api/trading/quote' && call.method === 'GET')"), true);

run("viewport", ["--width", "390", "--height", "844", "--mobile"]);
act(`document.documentElement.classList.add("ds-specimen");
document.documentElement.dataset.theme = "dark";
document.querySelector(".ds-ticket").scrollIntoView({ block: "center" })`);
layoutFits();
assert.equal(evaluate("getComputedStyle(document.querySelector('.ds-ticket')).getPropertyValue('--ds-color-surface').trim()"), "#202228");
for (const width of [320, 768]) {
  run("viewport", ["--width", String(width), "--height", "844", "--mobile"]);
  layoutFits();
}
await until(`!!${button("Refresh price")}`);
act("investmentFixture.failureStatus = 503");
click("Refresh price");
await until("document.querySelector('.ds-ticket').textContent.includes('Prices are temporarily unavailable')");
assert.equal(evaluate("document.querySelector('.ds-ticket').textContent.includes('Price valid for')"), false);
assert.equal(evaluate(`${button("Confirm sell")}.disabled`), true);
act("investmentFixture.failureStatus = 401");
click("Refresh price");
await until("document.querySelector('.ds-ticket').textContent.includes('Your session expired')");
assert.equal(evaluate(`!!${button("Confirm sell")}`), false);
run("goto", ["--url", origin + "/assets/nvdax?network=mainnet"]);
await until("document.querySelector('.ds-ticket__identity strong')?.textContent === 'NVDAx'");
assert.equal(evaluate("document.querySelector('.ds-ticket input').value"), "");
assert.equal(evaluate("document.querySelector('.ds-ticket [aria-checked=true]').textContent"), "Buy");
run("goto", ["--url", origin + "/assets/apple"]);
await until(`!!${button("Trading unavailable")}`);
assert.equal(evaluate(`${button("Trading unavailable")}.disabled`), true);
assert.equal(evaluate("document.querySelector('.ds-ticket input')"), null);
console.log("Passed: Buy/Sell keyboard navigation, exact-input review, debounce, expiry, refresh, focus, asset and funds isolation, disabled confirmation, failed refresh, auth expiry and responsive themes.");
