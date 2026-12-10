// Run against the synthetic app from scripts/serve-discover-fixture.mjs.
// Use the authenticated synthetic Orca page after setting its fixture cookie.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { getBase58Decoder } from "@solana/kit";
import { createCompatibilityPacket } from "../lib/transactions/privy-compatibility.mts";
import { decodeV0Transaction } from "../lib/transactions/wire.mts";

const page = process.argv[2];
assert.ok(page, "Pass the synthetic Orca page ID");
const orca = process.env.ORCA_CLI_COMMAND || "orca";
const originArgument = process.argv.find(argument => argument.startsWith("--origin="));
const origin = originArgument ? originArgument.slice("--origin=".length) :
  process.env.DEBRO_BROWSER_ORIGIN ?? "http://localhost:3000";
const canary = process.argv.includes("--canary");
const layout = process.argv.includes("--layout");
const execution = process.argv.includes("--execution");
const signing = process.argv.includes("--signing");
const sellFresh = process.argv.includes("--sell-fresh-lifecycle");
const lifecycle = process.argv.includes("--lifecycle") || sellFresh;
const historicalReview = process.argv.includes("--historical-finalized-review");
assert.ok(!signing || canary && !execution, "Use --canary --signing with the isolated signing fixture server");
assert.ok(!historicalReview || canary, "Use --canary with --historical-finalized-review");
const d4r3 = process.argv.includes("--d4-r3");
const directory = process.env.DEBRO_BROWSER_EVIDENCE_DIR ?? "docs/evidence/jupiter-spot-quotes/" + (d4r3 ? "d4-r3" : lifecycle ? "d4-r" : canary ? "c3.2" : "c2");
const asset = verifiedAssets.find(row => row.assetId === "aaplx");
const usdc = walletNetworks.mainnet.usdcMint;

function fixed(atoms, decimals) {
  const digits = String(atoms).padStart(decimals + 1, "0");
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}
function amount(atoms, decimals) {
  return fixed(atoms, decimals).replace(/\.?0+$/u, "");
}

// Offline holdings and settlement snapshots are declared here, separately from
// the review/quote fields the fixture returns. The browser then reads balances
// back from the application and the checks below reconcile the observed deltas
// against these snapshots instead of trusting the review's own numbers.
const solUsd = 150;
function ledgerSnapshot() {
  const holdings = sellFresh
    ? { aaplxAtoms: "572840", usdcAtoms: "10000000", solLamports: "42218061" }
    : { aaplxAtoms: "0", usdcAtoms: "10000000", solLamports: "42218061" };
  return {
    solUsd,
    holdings,
    settlements: {
      // Exact input debit, simulated asset credit, 5,159 network lamports and
      // the 1,559,560-lamport one-time token-account setup for a Buy.
      buy: { usdcDebitAtoms: "1000000", assetCreditAtoms: "286420", networkLamports: "5159", setupLamports: "1559560" },
      // A Sell's finalized USDC credit is deliberately not the quoted output.
      sell: sellFresh
        ? { assetDebitAtoms: "286420", usdcCreditAtoms: "1008824", networkLamports: "5000", setupLamports: "0" }
        : { assetDebitAtoms: "286420", usdcCreditAtoms: "1420000", networkLamports: "5000", setupLamports: "0" },
    },
  };
}
const ledger = ledgerSnapshot();
function applySettlement(holdings, settlement) {
  return {
    aaplxAtoms: String(BigInt(holdings.aaplxAtoms) - BigInt(settlement.assetDebitAtoms ?? "0") + BigInt(settlement.assetCreditAtoms ?? "0")),
    usdcAtoms: String(BigInt(holdings.usdcAtoms) - BigInt(settlement.usdcDebitAtoms ?? "0") + BigInt(settlement.usdcCreditAtoms ?? "0")),
    solLamports: String(BigInt(holdings.solLamports) - BigInt(settlement.networkLamports ?? "0") - BigInt(settlement.setupLamports ?? "0")),
  };
}
function networkUsdcAtoms(lamports) {
  return (BigInt(lamports) * BigInt(solUsd) + 500n) / 1000n;
}
// The UI must update from finalized effects without requesting a post-trade
// portfolio snapshot. The fixture's ledger is independent of the review.
function observedSettlement(direction) {
  const all = evaluate("investmentFixture.portfolioObservations ?? []");
  const record = evaluate("investmentFixture.lastSettlement ?? null");
  assert.equal(record?.direction, direction);
  assert.equal(all.some(observation => observation.landed && observation.direction === direction), false,
    "settlement must not require another portfolio request");
  return { before: all.findLast(observation => !observation.landed) ?? null, after: record.after, all };
}
function assertObservedSettlement({ direction, holdings, settlement }) {
  const expected = applySettlement(holdings, settlement);
  const { before, after } = observedSettlement(direction);
  if (before) {
    assert.equal(before.landed, false);
    assert.equal(before.aaplxAtoms, holdings.aaplxAtoms);
    assert.equal(before.usdcAtoms, holdings.usdcAtoms);
    assert.equal(before.solLamports, holdings.solLamports);
  }
  assert.equal(after.aaplxAtoms, expected.aaplxAtoms);
  assert.equal(after.usdcAtoms, expected.usdcAtoms);
  assert.equal(after.solLamports, expected.solLamports);
  // Deltas read back from the application, not from the review fields.
  assert.equal(BigInt(holdings.aaplxAtoms) - BigInt(after.aaplxAtoms),
    BigInt(settlement.assetDebitAtoms ?? "0") - BigInt(settlement.assetCreditAtoms ?? "0"));
  assert.equal(BigInt(after.usdcAtoms) - BigInt(holdings.usdcAtoms),
    BigInt(settlement.usdcCreditAtoms ?? "0") - BigInt(settlement.usdcDebitAtoms ?? "0"));
  assert.equal(BigInt(holdings.solLamports) - BigInt(after.solLamports),
    BigInt(settlement.networkLamports ?? "0") + BigInt(settlement.setupLamports ?? "0"));
  return { before, after, expected };
}
function setFixtureHoldings(holdings) {
  act(`(() => {
    const key = "debro-browser-fixture";
    const stored = sessionStorage.getItem(key);
    if (stored) {
      const args = JSON.parse(stored);
      const ledgerIndex = args.length > 9 ? 8 : args.length - 1;
      args[ledgerIndex] = { ...args[ledgerIndex], holdings: ${JSON.stringify(holdings)} };
      sessionStorage.setItem(key, JSON.stringify(args));
    }
    if (window.investmentFixture?.ledger) investmentFixture.ledger.holdings = ${JSON.stringify(holdings)};
  })()`);
}

function run(command, args = []) {
  const result = JSON.parse(execFileSync(orca, [command, "--page", page, ...args, "--json"], { encoding: "utf8" }));
  assert.ok(result.ok, result.error?.code);
  return result.result;
}
function evaluate(expression) {
  return JSON.parse(run("eval", ["--expression", `JSON.stringify((${expression}) ?? null)`]).result);
}
function act(source) {
  run("eval", ["--expression", source]);
}
async function until(expression) {
  for (let count = 0; count < 140; count++) {
    // A background Orca tab may defer compositor frames that release streamed Suspense boundaries.
    if (count % 20 === 0) run("screenshot");
    if (evaluate(expression)) return;
    await pause(120);
  }
  assert.fail("Timed out: " + expression);
}
function button(label) {
  return `[...document.querySelectorAll('.ds-ticket button')].find(button => button.getClientRects().length && button.textContent.trim() === ${JSON.stringify(label)})`;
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
function quoteFixture(asset, usdc, canary, execution, signingPacket, recovering = false, lifecycle = false, sellFresh = false, ledger = null, historical = false) {
  function decimalAmount(atoms, decimals) {
    const digits = String(atoms).padStart(decimals + 1, "0");
    return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`.replace(/\.?0+$/u, "");
  }
  const nativeFetch = window.fetch.bind(window);
  const fixture = { calls: [], sdkCalls: [], duration: 30_000, outputDelta: BigInt(0), failureStatus: null, ledger,
    holdCurrent: false, ...signingPacket };
  const solUsd = BigInt(fixture.ledger?.solUsd ?? 150);
  // Independent network-cost conversion from the settlement lamports, not from
  // any value the review or quote response returned. 6-decimal USDC atoms.
  const networkUsdc = (direction) => {
    const lamports = BigInt(fixture.ledger?.settlements?.[direction]?.networkLamports ?? "5000");
    return decimalAmount((lamports * solUsd + BigInt(500)) / BigInt(1000), 6);
  };
  window.investmentFixture = fixture;
  const wallet = fixture.wallet ?? "11111111111111111111111111111111"; // Synthetic browser display data.
  const operationId = "00000000-0000-4000-8000-000000000003";
  const journal = "debro-fixture-journal";
  if (lifecycle || historical) fixture.operation = JSON.parse(sessionStorage.getItem(journal) ?? "null");
  if (recovering) fixture.operation = { operationId, status: "expired", expiredUnsubmitted: true, canResumeSigning: false };
  const validFor = lifecycle ? 600_000 : 60_000;
  window.fetch = (input, options) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (canary && url.pathname === "/api/portfolio" && url.searchParams.get("view") === "association") {
      return nativeFetch("/api/auth/session").then(async response => { const session = await response.json(); return Response.json({ associatedWallets: [wallet], associationVerifiedAt: Date.now(), network: "mainnet", sessionScope: response.headers.get("X-DeBro-Session-Scope"), expiresAt: session.expiresAt }); });
    }
    if (canary && ["/api/portfolio", "/api/trading/canary-balance"].includes(url.pathname)) {
      const now = Date.now();
      if (recovering) return Promise.resolve(Response.json({ cluster: "mainnet", walletCount: 0, positions: [],
        status: "fresh", fundsStatus: "disabled", fetchedAt: now }));
      const evidence = { cluster: "mainnet", wallet, verifiedAt: now, validUntil: now + validFor };
      const scale = { cluster: "mainnet", mint: asset.mint, tokenProgram: asset.tokenProgram, decimals: asset.decimals,
        scaled: true, multiplier: 1.003802, validUntil: now + validFor,
        clock: { slot: "200", unixTimestamp: String(Math.floor(now / 1000)), observedAt: now, validUntil: now + validFor } };
      const landed = lifecycle && fixture.operation?.status === "finalized";
      const selling = lifecycle && (fixture.lastReview?.presentation?.direction === "sell" ||
        fixture.operation?.settlement?.direction === "sell" || fixture.operation?.summary?.direction === "sell");
      const isSell = sellFresh || selling;
      // Holdings and settlement effects are offline snapshots supplied by the
      // harness. They are never copied from the review or quote response, so the
      // balances the application reads back are independent of what it showed.
      const holdings = fixture.ledger?.holdings ?? { aaplxAtoms: isSell ? "572840" : "0", usdcAtoms: "10000000", solLamports: "42218061" };
      const direction = landed
        ? fixture.operation?.settlement?.direction ?? fixture.operation?.summary?.direction ?? (isSell ? "sell" : "buy")
        : null;
      const settlement = direction ? fixture.ledger?.settlements?.[direction] ?? null : null;
      const applied = settlement ? {
        aaplxAtoms: BigInt(holdings.aaplxAtoms) - BigInt(settlement.assetDebitAtoms ?? "0") + BigInt(settlement.assetCreditAtoms ?? "0"),
        usdcAtoms: BigInt(holdings.usdcAtoms) - BigInt(settlement.usdcDebitAtoms ?? "0") + BigInt(settlement.usdcCreditAtoms ?? "0"),
        solLamports: BigInt(holdings.solLamports) - BigInt(settlement.networkLamports ?? "0") - BigInt(settlement.setupLamports ?? "0"),
      } : null;
      const shares = applied ? applied.aaplxAtoms : isSell ? BigInt(holdings.aaplxAtoms) : BigInt(0);
      const total = lifecycle ? String(applied ? applied.usdcAtoms : BigInt(holdings.usdcAtoms)) : "22000000";
      const available = lifecycle ? fixture.operation?.status === "pending"
        ? (isSell ? holdings.usdcAtoms : String(BigInt(holdings.usdcAtoms) - BigInt("2000000"))) : total : "20000000";
      const solLamports = String(applied ? applied.solLamports : BigInt(holdings.solLamports));
      if (url.pathname === "/api/trading/canary-balance") return Promise.resolve(Response.json({
        assetId: asset.assetId, planningAvailable: true, confirmationAvailable: Boolean(signingPacket || execution),
        buy: { ...evidence, mint: usdc, availableAtoms: available },
        sell: { ...evidence, mint: asset.mint, availableAtoms: isSell ? String(shares) : "2962123", mintEvidence: scale },
      }));
      if (fixture.portfolioFails) return Promise.resolve(Response.json({}, { status: 503 }));
      fixture.nativeLamports = solLamports;
      fixture.portfolioObservations ??= [];
      fixture.portfolioObservations.push({ landed: Boolean(landed), direction, aaplxAtoms: String(shares), usdcAtoms: total,
        usdcAvailableAtoms: available, solLamports });
      if (applied) fixture.lastSettlement = { direction, holdings, settlement, after: {
        aaplxAtoms: String(applied.aaplxAtoms), usdcAtoms: String(applied.usdcAtoms), solLamports: String(applied.solLamports) } };
      const positions = shares > 0n ? [{
        asset: { id: asset.assetId, issuerId: asset.assetId, ticker: asset.symbol, name: asset.name, mint: asset.mint, type: "stock", logo: "/demo-assets/apple.png", verification: "verified", decimals: asset.decimals, tokenProgram: asset.tokenProgram },
        rawAmount: String(shares), decimals: 8, baseAmount: decimalAmount(shares, 8), uiAmount: decimalAmount(shares * BigInt(1003802) / BigInt(1000000), 8),
        multiplier: 1.003802, scaled: true, accounts: 1, quantityValidUntil: now + validFor,
      }] : [];
      const usdcProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
      const tokenAccounts = [{ address: "fixture-usdc", owner: wallet, mint: usdc, program: usdcProgram, decimals: 6, atoms: total, state: "initialized" },
        ...(shares > 0n ? [{ address: "fixture-stock", owner: wallet, mint: asset.mint, program: asset.tokenProgram, decimals: asset.decimals, atoms: String(shares), state: "initialized" }] : [])];
      return Promise.resolve(Response.json({ cluster: "mainnet", walletCount: 1, associatedWallets: [wallet], positions,
        positionsStatus: "fresh", fundsStatus: "fresh", status: "fresh", fetchedAt: now, associationVerifiedAt: now,
        observationSlots: { sol: landed ? "201" : "200", tokenPrograms: { [usdcProgram]: landed ? "201" : "200", [asset.tokenProgram]: landed ? "201" : "200" } },
        tokenAccounts, solLamports, usdcTotalAtoms: total, usdcAvailableAtoms: total,
        walletBalances: [{ address: wallet, solLamports, usdcTotalAtoms: total, usdcAvailableAtoms: total }],

      }));
    }
    if (url.pathname === "/api/trading/reference-costs") return Promise.resolve(Response.json({ solUsd: 150, usdcUsd: 1 }));
    if (url.pathname === "/api/assets/market-data") {
      const now = Date.now();
      return Promise.resolve(Response.json({ retrievedAt: now, assets: [{
        ...asset, network: "solana-mainnet", imageUrl: "/demo-assets/apple.png", indicativePriceUsd: "351.27",
        change24hPercent: "0.45", priceScope: "individual_xstock", availability: "available", freshness: "fresh",
        metadataRetrievedAt: now, priceRetrievedAt: now, statisticsRetrievedAt: now,
        volume24hUsd: "451200", marketCapUsd: "39482000", liquidityUsd: "274000", fullyDilutedValuationUsd: "39482000",
        eligibleForValuation: false, statisticsFreshness: "fresh", priceFreshness: "fresh",
        onchainValuation: { rawSupply: "1000000000.0", normalizedSupply: "10", priceUsd: "350", fdvUsd: "3500" },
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
          if (lifecycle) {
            if (body.signedTransaction !== fixture.signed) return Promise.resolve(Response.json({}, { status: 422 }));
            const presentation = fixture.lastReview?.presentation;
            fixture.operation = { operationId, status: "pending", stage: "investment-pending", submittedAt: Date.now(),
              summary: presentation ? { direction: presentation.direction, input: presentation.display.input,
                output: presentation.display.output } : { direction: "buy", input: "1", output: "0.00287510" } };
            sessionStorage.setItem(journal, JSON.stringify(fixture.operation));
          } else fixture.operation = { operationId, status: "pending", uncertain: true };
        }
      }
      if (lifecycle && !recovering && ["current", "status"].includes(body.action) && body.wallet === null) {
        // The wallet/session is still initializing. Answering recovery now races
        // the first render and can discard a finalized result; the next poll has
        // the authenticated wallet.
        return Promise.resolve(Response.json({ operationId: null }));
      }
      if (lifecycle && ["current", "status"].includes(body.action) && fixture.statusFailures > 0) {
        fixture.statusFailures--;
        return Promise.resolve(Response.json({}, { status: 503 }));
      }
      if (body.action === "current" && fixture.holdCurrent) {
        // Hold the historical recovery response so the review opens first, then
        // release it to prove an older finalized investment cannot dismiss it.
        return new Promise(resolve => {
          fixture.releaseCurrent = () => {
            fixture.holdCurrent = false;
            fixture.currentReleased = (fixture.currentReleased ?? 0) + 1;
            resolve(Response.json(fixture.operation ?? { operationId: null }));
          };
        });
      }
      if (execution && body.action === "decline") return Promise.resolve(Response.json({ status: "partial-completion" }));
      if (body.action === "current") fixture.currentResolved = (fixture.currentResolved ?? 0) + 1;
      if (lifecycle && fixture.operation?.status === "finalized" && fixture.operation?.settlement) {
        const direction = fixture.operation.settlement.direction;
        const holdings = fixture.ledger.holdings, settlement = fixture.ledger.settlements[direction];
        const after = { aaplxAtoms: String(BigInt(holdings.aaplxAtoms) - BigInt(settlement.assetDebitAtoms ?? "0") + BigInt(settlement.assetCreditAtoms ?? "0")),
          usdcAtoms: String(BigInt(holdings.usdcAtoms) - BigInt(settlement.usdcDebitAtoms ?? "0") + BigInt(settlement.usdcCreditAtoms ?? "0")),
          solLamports: String(BigInt(holdings.solLamports) - BigInt(settlement.networkLamports ?? "0") - BigInt(settlement.setupLamports ?? "0")) };
        const token = (mint, program, decimals, atoms) => ({ owner: wallet, mint, program, decimals, atoms });
        const usdcProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
        fixture.operation.settlementSlot = "201";
        fixture.operation.portfolioEffects = { operationId: fixture.operation.operationId, slot: "201", wallet,
          sol: { before: holdings.solLamports, after: after.solLamports }, tokens: [
            { address: "fixture-usdc", before: token(usdc, usdcProgram, 6, holdings.usdcAtoms), after: token(usdc, usdcProgram, 6, after.usdcAtoms) },
            { address: "fixture-stock", before: holdings.aaplxAtoms === "0" ? null : token(asset.mint, asset.tokenProgram, asset.decimals, holdings.aaplxAtoms),
              after: token(asset.mint, asset.tokenProgram, asset.decimals, after.aaplxAtoms) } ] };
        fixture.lastSettlement = { direction, holdings, settlement, after };
      }
      return Promise.resolve(Response.json(fixture.operation ?? { operationId: null }));
    }
    if (canary && url.pathname === "/api/trading/investment-plan") {
      const body = JSON.parse(options.body);
      Object.assign(fixture.calls.at(-1), { body });
      if (fixture.transientPlans > 0) {
        fixture.transientPlans--;
        return Promise.resolve(Response.json({ reason: "no-supported-route", retryAfterMs: fixture.retryDelay ?? 150 }));
      }
      const buy = body.direction === "buy";
      const sponsored = buy && (!fixture.scenario || fixture.scenario === "sponsored");
      const atoms = BigInt(body.inputAtoms);
      const invested = atoms;
      const cash = decimalAmount(buy ? atoms : atoms * BigInt(3522) / BigInt(1000), 6);
      const stock = decimalAmount(buy ? invested * BigInt(284) / BigInt(1000) : invested, 8);
      const presentedAt = Date.now(), expiresAt = presentedAt + 30_000;
      const response = Response.json({ presentedAt, terms: {
        inputAtoms: String(invested), outputAtoms: "2800000", minimumOutputAtoms: "2700000", expiresAt,
        display: { input: buy ? decimalAmount(invested, 6) : stock, output: buy ? stock : cash,
          minimum: buy ? "0.01350" : "10.15", orderPrice: "351.58", tradingRate: "0.0116" },
        ...(fixture.omitPlanCosts ? {} : { costs: {
          total: cash,
          sponsored, additional: sponsored ? "0" : fixture.scenario === "unknown" ? null : "0.11",
          setup: sponsored ? "0" : "0.109", setupRequired: !sponsored, network: sponsored ? "0" : "0.001",
          tradingRate: "0.0116",
          alternative: buy && atoms < BigInt(8500000) && !sponsored && fixture.scenario !== "unknown"
            ? { amount: "8.5", expiresAt: presentedAt + (fixture.scenario === "expired" ? -1 : 29_000) } : null } }),
      } });
      if (body.inputAtoms === fixture.delayPlanAtoms) return new Promise(resolve => setTimeout(() => {
        fixture.delayedPlanDelivered = true;
        resolve(response);
      }, 2000));
      return Promise.resolve(response);
    }
    if (canary && url.pathname === "/api/trading/canary-review") {
      const body = JSON.parse(options.body);
      Object.assign(fixture.calls.at(-1), { body });
      if (fixture.reviewFailure) return Promise.resolve(Response.json(fixture.reviewFailure, { status: 422 }));
      if (fixture.reviewFailures?.length) {
        const { status, code, retryAfterMs, newReviewKey, delayResponseMs } = fixture.reviewFailures.shift();
        if (!status) return Promise.reject(new TypeError("fixture response lost"));
        const response = Response.json({ diagnostic: { code },
          ...(retryAfterMs === undefined ? {} : { recovery: { retryAfterMs, newReviewKey } }) }, { status });
        return delayResponseMs ? new Promise(resolve => setTimeout(() => resolve(response), delayResponseMs)) : Promise.resolve(response);
      }
      const buy = body.direction === "buy";
      const input = BigInt(body.inputAtoms);
      const cashAtoms = buy ? input : (input * BigInt(3522) / BigInt(1_000));
      const stockAtoms = buy ? input * BigInt(284) / BigInt(1000) : input;
      const cash = decimalAmount(cashAtoms, 6);
      const stock = decimalAmount(stockAtoms * BigInt(1003802) / BigInt(1_000_000), 8);
      // The managed-flow Sell floor is independently below the quote, never equal.
      const minimumAtoms = buy ? stockAtoms : cashAtoms * BigInt(99) / BigInt(100);
      const minimum = buy ? stock : decimalAmount(minimumAtoms, 6);
      const presentedAt = Date.now();
      const expiresAt = presentedAt + 30_000;
      const network = networkUsdc(buy ? "buy" : "sell");
      const display = { input: buy ? cash : stock, output: buy ? stock : cash, minimum,
        orderPrice: "351.42", tradingRate: "0.0116", additionalFees: network, totalSettlement: cash };
      const requestedSlippageBps = body.slippage?.mode === "custom" ? body.slippage.bps : null;
      const priceImpactBps = fixture.reviewPriceImpactBps ?? 37;
      const review = { canConfirm: Boolean(signingPacket), operationId,
        commitment: "a".repeat(64), messageCommitment: fixture.messageCommitment,
        presentedAt, terms: { inputAtoms: String(input),
        outputAtoms: String(buy ? stockAtoms : cashAtoms), minimumOutputAtoms: String(minimumAtoms), expiresAt,
        display },
        presentation: { inputAtoms: String(input), outputAtoms: String(buy ? stockAtoms : cashAtoms),
          minimumOutputAtoms: String(minimumAtoms), expiresAt, display, direction: body.direction,
          requestedSlippageBps, returnedSlippageBps: requestedSlippageBps ?? 0,
          priceImpactBps, priceImpactFavorable: priceImpactBps > 0,
          costs: { budget: cash, invested: cash, preparation: null, total: cash, sponsored: false, additional: network, setup: "0",
            setupRequired: false, network, tradingRate: "0.0116", fundingTradingRate: null, alternative: null } } };
      fixture.lastReview = review;
      return Promise.resolve(Response.json(review));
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
    const response = Response.json({
      assetId, direction, inputAtoms: String(inputRaw), outputAtoms: String(outputRaw), minimumOutputAtoms: String(min),
      inputMint: buy ? usdc : asset.mint, outputMint: buy ? asset.mint : usdc, network: "solana-mainnet",
      requestedInputQuantity: inputQuantity, eligibleForExecution: false, retrievedAt: new Date(now).toISOString(), displayAsOf: new Date(now).toISOString(),
      expiresAt: null, displayFreshUntil: new Date(now + fixture.duration).toISOString(),
      displayAmounts: {
        input: buy ? cash(inputRaw) : stock(inputRaw), output: buy ? stock(outputRaw) : cash(outputRaw),
        minimumOutput: buy ? stock(min) : cash(min), scaledUiEvidence: { verifiedUntil: new Date(now + 30_000).toISOString() },
      },
      fees: { bps: buy ? 10 : null, gasless: true, signatureLamports: "0", rentLamports: "0" },
    });
    if (inputAtoms === fixture.delayPlanAtoms) return new Promise(resolve => setTimeout(() => {
      fixture.delayedPlanDelivered = true; resolve(response);
    }, 2000));
    return Promise.resolve(response);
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
function fixtureArguments(recovering = false, historical = false) {
  return [asset, usdc, canary, execution, signingPacket ?? null, recovering, lifecycle, sellFresh, ledger, historical];
}
function installFixture(recovering = false, historical = false) {
  act(`(${quoteFixture.toString()})(...${JSON.stringify(fixtureArguments(recovering, historical))})`);
  act('window.dispatchEvent(new Event("online"))');
}
function setupReload(recovering = false, historical = false) {
  act(`sessionStorage.setItem("debro-browser-fixture", ${JSON.stringify(JSON.stringify(fixtureArguments(recovering, historical)))})`);
}
async function openTicket(recovering = false) {
  if (signing) setupReload(recovering);
  run("goto", ["--url", origin + "/assets/aaplx?network=mainnet"]);
  run("viewport", ["--width", "1440", "--height", "1000"]);
  if (signing) {
    await until('typeof investmentFixture !== "undefined" && investmentFixture.calls.some(call => call.body?.action === "current")');
  } else {
    await until("!!document.querySelector('.ds-ticket input')");
    installFixture(recovering);
  }
  assert.equal(evaluate("document.hidden"), false);
  if (canary && !recovering) {
    await until('investmentFixture.calls.some(call => call.body?.action === "current") || document.querySelector(".ds-ticket__balance")?.textContent.includes("USDC")');
    const portfolioLink = signing ? "a[href='/portfolio']" : ".detail-activity a[href='/portfolio']";
    act(`document.querySelector(${JSON.stringify(portfolioLink)}).click()`);
    await until('location.pathname === "/portfolio" && !!document.querySelector(".portfolio-refresh")');
    if (!evaluate('typeof investmentFixture !== "undefined"')) installFixture();
    await until('!document.querySelector(".portfolio-refresh")?.disabled');
    act('document.querySelector(".portfolio-refresh").click()');
    await until('!document.querySelector(".portfolio-refresh")?.disabled');
    act('history.back()');
    await until('!!document.querySelector(".ds-ticket input") && document.querySelector(".ds-ticket__balance").textContent.includes(' + JSON.stringify(lifecycle ? "10.00 USDC" : "20.00 USDC") + ')');
  }
}
if (lifecycle) {
  run("goto", ["--url", origin]);
  act('sessionStorage.removeItem("debro-fixture-journal"); sessionStorage.removeItem("debro-browser-fixture"); Object.keys(sessionStorage).filter(key => key.startsWith("debro:investment:dismissed:")).forEach(key => sessionStorage.removeItem(key)); Object.keys(localStorage).filter(key => key.startsWith("debro:mainnet:investment:acknowledged:")).forEach(key => localStorage.removeItem(key));');
}
if (historicalReview) {
  const ticket = '[...document.querySelectorAll(".ds-ticket")].find(ticket => ticket.getClientRects().length)';
  const historicalBuy = {
    operationId: "00000000-0000-4000-8000-000000000010", status: "finalized", stage: "investment-finalized",
    summary: { direction: "buy", input: "1", output: "0.00287509" },
    settlement: { direction: "buy", input: "1", output: "0.00287509", additional: null, nativeCosts: "0.00156971", scaled: true },
  };
  async function loadHistoricalTicket() {
    run("goto", ["--url", origin]);
    act(`sessionStorage.removeItem("debro-fixture-journal"); sessionStorage.removeItem("debro-browser-fixture");
      Object.keys(sessionStorage).filter(key => key.startsWith("debro:investment:dismissed:")).forEach(key => sessionStorage.removeItem(key));
      sessionStorage.setItem("debro-fixture-journal", ${JSON.stringify(JSON.stringify(historicalBuy))});`);
    setupReload(false, true);
    run("goto", ["--url", origin + "/assets/aaplx?network=mainnet"]);
    run("viewport", ["--width", "1440", "--height", "1000"]);
    await until("!!document.querySelector('.ds-ticket input') && typeof investmentFixture !== 'undefined'");
    await until("investmentFixture.currentResolved > 0");
    assert.equal(evaluate("document.hidden"), false);
  }
  async function beginReview(direction) {
    act(`document.querySelector(".ds-ticket [role=radio]:${direction === "sell" ? "last" : "first"}-of-type").click()`);
    await until(`document.querySelector(".ds-ticket label")?.textContent.includes(${JSON.stringify(direction === "sell" ? "Quantity to sell" : "Amount to invest")})`);
    fill(direction === "sell" ? "0.002" : "1");
    await until(`${button("Review order")}?.disabled === false`);
    // The historical recovery has already settled statusReady. Hold the next
    // recovery read so the review is open when that older response returns.
    act('investmentFixture.holdCurrent = true; delete investmentFixture.releaseCurrent; delete investmentFixture.currentReleased;');
    click("Review order");
    const confirm = direction === "sell" ? "Confirm sell" : "Confirm buy";
    await until(`!!${button(confirm)}`);
    await until('typeof investmentFixture.releaseCurrent === "function"');
    assert.equal(evaluate(`!!${ticket}?.querySelector("input")`), false, `${direction} review must replace the edit ticket`);
    return confirm;
  }
  function assertOpenReview(confirm, direction) {
    assert.equal(evaluate(`!!${button(confirm)}`), true, `${direction} review closed after historical recovery`);
    assert.equal(evaluate(`${ticket}?.textContent.includes("Review order")`), true);
    // A finalized historical operation recovered through `current` must not
    // project its "Investment completed" stage into the new review.
    assert.equal(evaluate(`${ticket}?.textContent.includes("Investment completed")`), false,
      `${direction} review showed the historical operation stage`);
    assert.equal(evaluate(`${button(confirm)}?.disabled`), !signing, `${direction} confirmation availability`);
  }
  await loadHistoricalTicket();
  // Force the read-only ticket through requestPrice instead of the direct
  // preview path so its recovery read and the historical response also race.
  if (!signing) act("investmentFixture.omitPlanCosts = true;");
  const sell = await beginReview("sell");
  assertOpenReview(sell, "sell");
  act("investmentFixture.releaseCurrent()");
  await until("investmentFixture.currentReleased > 0");
  await pause(250);
  assertOpenReview(sell, "sell");
  click("Back");
  await until('!!document.querySelector(".ds-ticket input")');
  const buy = await beginReview("buy");
  assertOpenReview(buy, "buy");
  act("investmentFixture.releaseCurrent()");
  await until("investmentFixture.currentReleased > 0");
  await pause(250);
  assertOpenReview(buy, "buy");
  click("Back");
  await until('!!document.querySelector(".ds-ticket input")');
  act('sessionStorage.removeItem("debro-browser-fixture"); sessionStorage.removeItem("debro-fixture-journal");');
  console.log(`Passed: historical finalized Buy recovery leaves ${signing ? "execution-enabled" : "read-only"} Buy and Sell reviews open.`);
  process.exit(0);
}
await openTicket();
if (layout) {
  const ticket = '[...document.querySelectorAll(".ds-ticket")].find(element => element.getClientRects().length)';
  const side = 'document.querySelector(".detail-side-column")';
  const quick = 'document.querySelector(".detail-quick-trade")';
  const headerBottom = 'document.querySelector(".shell-header").getBoundingClientRect().bottom';
  const layoutDirectory = process.env.DEBRO_BROWSER_EVIDENCE_DIR ?? "docs/evidence/issue-231";
  mkdirSync(layoutDirectory, { recursive: true });
  const results = [];
  const calls = () => evaluate("investmentFixture.calls.length");
  const captureLayout = name => copyFileSync(run("screenshot").path, `${layoutDirectory}/${name}.png`);
  async function viewport(width, height) {
    run("viewport", ["--width", String(width), "--height", String(height), ...(width < 500 ? ["--mobile"] : [])]);
    await pause(300);
  }
  function assertStickyTop(label) {
    assert.equal(evaluate(`getComputedStyle(${side}).position`), "sticky", `${label}: side column must stay pinned`);
    const gap = evaluate(`Math.round(${side}.getBoundingClientRect().top - ${headerBottom})`);
    assert.ok(gap >= 11 && gap <= 14, `${label}: pinned top gap was ${gap}`);
  }
  function assertTicketActionReachable(label) {
    act(`(() => { const order = ${ticket}; if (order) order.scrollTop = order.scrollHeight; })()`);
    const action = evaluate(`(() => {
      const order = ${ticket};
      const button = [...order.querySelectorAll(".ds-button--lg")].find(element => element.getClientRects().length && !element.closest(".ds-order-settings"));
      if (!button) return null;
      const box = order.getBoundingClientRect(), rect = button.getBoundingClientRect();
      return { inside: rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1,
        visible: rect.top >= 0 && rect.bottom <= innerHeight, text: button.textContent.trim() };
    })()`);
    assert.ok(action, `${label}: ticket action exists`);
    assert.equal(action.inside, true, `${label}: action is clipped by the ticket`);
    assert.equal(action.visible, true, `${label}: action is outside the viewport (${action.text})`);
  }
  async function checkViewport(width, height) {
    await viewport(width, height);
    const label = `${width}x${height}`;
    act("window.scrollTo(0, 0)");
    act("document.activeElement?.blur()");
    await pause(250);
    const stacked = evaluate(`getComputedStyle(${side}).display === "contents"`);
    if (stacked) {
      assert.equal(evaluate(`${side}.dataset.sticky`), "none", `${label}: stacked layout must not fake a sticky column`);
      await until(`${quick}?.dataset.visible === "true"`);
      const aboveNavigation = evaluate(`(() => { const rect = ${quick}.getBoundingClientRect();
        const nav = document.querySelector(".shell-mobile-nav");
        return !nav || getComputedStyle(nav).display === "none" || rect.bottom <= nav.getBoundingClientRect().top + 1; })()`);
      assert.equal(aboveNavigation, true, `${label}: quick action overlaps navigation`);
      const quickBounds = evaluate(`(() => { const rect = ${quick}.getBoundingClientRect();
        return { left: Math.round(rect.left), right: Math.round(rect.right), viewport: innerWidth }; })()`);
      assert.ok(quickBounds.left >= 0 && quickBounds.right <= quickBounds.viewport,
        `${label}: quick action outside the viewport ${JSON.stringify(quickBounds)}`);
      const before = calls();
      act(`${quick}.click()`);
      await until(`(() => { const rect = ${ticket}.getBoundingClientRect(); return rect.top < innerHeight && rect.bottom > 0; })()`);
      await until(`${quick}?.dataset.visible !== "true"`);
      assert.equal(calls(), before, `${label}: quick action must not request another quote`);
      if (evaluate(`Boolean(${ticket}.querySelector("input"))`)) {
        assert.equal(evaluate(`document.activeElement === ${ticket}.querySelector("input")`), true, `${label}: quick action focuses the same ticket input`);
      }
    } else {
      assert.notEqual(evaluate(`${side}.dataset.sticky`), "none", `${label}: wide layout must pin the ticket`);
      act("window.scrollTo(0, document.documentElement.scrollHeight)");
      await pause(350);
      assertStickyTop(label);
      assertTicketActionReachable(label);
      if (evaluate(`${side}.dataset.sticky`) === "pinned") {
        assert.equal(evaluate(`Boolean(document.querySelector(".detail-market-below .detail-market"))`), true,
          `${label}: Market info must remain accessible when it cannot share the column`);
      }
    }
    captureLayout(`layout-${width}x${height}`);
    results.push({ viewport: label, stacked, mode: evaluate(`${side}.dataset.sticky`) });
  }
  for (const [width, height] of [[1440, 900], [1280, 720], [1440, 600], [1024, 768], [768, 900], [844, 390], [390, 844], [320, 844]]) {
    await checkViewport(width, height);
  }
  await viewport(1440, 600);
  act('document.querySelector(".ds-order-settings summary")?.click()');
  await until('document.querySelector(".ds-order-settings")?.open === true');
  assertStickyTop("expanded settings");
  assertTicketActionReachable("expanded settings");
  captureLayout("layout-1440x600-settings");
  act('document.querySelector(".ds-order-settings summary")?.click()');
  act("investmentFixture.failureStatus = 503");
  fill("2");
  await until(`document.querySelector(".ds-ticket").textContent.includes("temporarily unavailable")`);
  assertStickyTop("error");
  assertTicketActionReachable("error");
  captureLayout("layout-1440x600-error");
  act("investmentFixture.failureStatus = null");
  fill("1");
  await until(`${button("Review order")}?.disabled === false`);
  click("Review order");
  await until(`!!${button("Confirm buy")} || !!${button("Confirm sell")}`);
  assertStickyTop("review");
  assertTicketActionReachable("review");
  captureLayout("layout-1440x600-review");
  await viewport(1440, 900);
  act('[...document.querySelectorAll(".ds-ticket details")].forEach(details => { details.open = true; })');
  await pause(500);
  assertStickyTop("tall review");
  assertTicketActionReachable("tall review");
  captureLayout("layout-1440x900-review-tall");
  await viewport(390, 844);
  act("window.scrollTo(0, 0); document.activeElement?.blur()");
  await until(`${quick}?.dataset.visible === "true"`);
  assert.equal(evaluate(`${quick}.textContent`), "View order review");
  const beforeReview = calls();
  act(`${quick}.click()`);
  await until(`document.activeElement === ${ticket}.querySelector("h2[tabindex='-1']")`);
  assert.equal(calls(), beforeReview, "quick review action must not request another quote");
  captureLayout("layout-390x844-review");
  click("Back");
  await until(`!!${ticket}.querySelector("input")`);
  await viewport(1440, 900);
  if (evaluate(`[...document.querySelectorAll(".detail-research .ds-tabs button")].some(element => /research/i.test(element.textContent))`)) {
    act(`[...document.querySelectorAll(".detail-research .ds-tabs button")].find(element => /research/i.test(element.textContent)).click()`);
    await pause(500);
    act("window.scrollTo(0, document.documentElement.scrollHeight)");
    await pause(350);
    assertStickyTop("long research");
    captureLayout("layout-1440x900-research");
  }
  writeFileSync(`${layoutDirectory}/browser-layout-checks.json`, JSON.stringify(results, null, 2) + "\n");
  console.log("Passed: Buy/Sell stays pinned through full Asset Detail scrolling, its action remains reachable in short, settings and review states, Market info stays accessible, and the stacked quick action focuses the same ticket without an extra quote request.");
  process.exit(0);
}
if (sellFresh) {
  const ticket = '[...document.querySelectorAll(".ds-ticket")].find(ticket => ticket.getClientRects().length)';
  const modal = 'document.querySelector(".investment-completion[open]")';
  function captureBoth(name, selector = ".ds-ticket") {
    for (const [mode, width, height] of [["desktop", 1440, 1000], ["mobile", 390, 844]]) {
      run("viewport", ["--width", String(width), "--height", String(height), ...(mode === "mobile" ? ["--mobile"] : [])]);
      act(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.getClientRects().length).scrollIntoView({block:"center"});`);
      assert.equal(evaluate("document.documentElement.scrollWidth > innerWidth"), false);
      capture(`${name}-${mode}`);
    }
    run("viewport", ["--width", "1440", "--height", "1000"]);
  }
  act('document.querySelector(".ds-ticket [role=radio]:last-of-type").click()');
  await until('!!document.querySelector(".ds-ticket input")');
  fill("0.00287509");
  await until(`${button("Review order")}?.disabled === false`);
  click("Review order");
  await until(`${button("Confirm sell")}?.disabled === false`);
  const review = evaluate('investmentFixture.calls.filter(call => call.path === "/api/trading/canary-review").map(call => call.body).at(-1)');
  assert.equal(review.direction, "sell");
  assert.equal(review.inputAtoms, "286420");
  const reviewTerms = evaluate("investmentFixture.lastReview.terms");
  assert.equal(reviewTerms.inputAtoms, "286420");
  assert.equal(reviewTerms.outputAtoms, "1008771");
  assert.equal(reviewTerms.minimumOutputAtoms, "998683");
  assert.ok(BigInt(reviewTerms.minimumOutputAtoms) < BigInt(reviewTerms.outputAtoms));
  // The reviewed debit agrees with the offline settlement snapshot, but the
  // finalized USDC credit is deliberately independent of the quoted output.
  assert.equal(ledger.settlements.sell.assetDebitAtoms, reviewTerms.inputAtoms);
  assert.notEqual(ledger.settlements.sell.usdcCreditAtoms, reviewTerms.outputAtoms);
  assert.match(evaluate(`${ticket}.textContent`), /Slippage toleranceAuto \(effective 0%\)/u);
  assert.match(evaluate(`${ticket}.textContent`), /Price impact\+0\.37%/u);
  assert.match(evaluate(`${ticket}.textContent`), /Additional costs≈ 0\.00075 USDC/u);
  captureBoth("fresh-sell-review");
  const presentation = evaluate("investmentFixture.lastReview.presentation");
  assert.equal(presentation.direction, "sell");
  act('investmentFixture.sdkMode = "success"');
  act(`{ const confirm = ${button("Confirm sell")}; confirm.click(); confirm.click(); }`);
  await until(`${ticket}?.textContent.includes("Processing your order") && investmentFixture.operation?.status === "pending"`);
  const writes = evaluate('investmentFixture.calls.filter(call => ["approve","sign","submit"].includes(call.body?.action)).map(call => call.body)');
  assert.deepEqual(writes.map(write => write.action), ["approve", "sign", "submit"]);
  assert.equal(writes.at(-1).signedTransaction, signingPacket.signed);
  assert.equal(evaluate("investmentFixture.sdkCalls.length"), 1);
  assert.equal(evaluate("investmentFixture.sdkCalls[0].showWalletUIs"), false);
  captureBoth("fresh-sell-processing");
  // Settlement is independently observed: a favorable actual USDC credit that
  // differs from the quote, with the exact raw debit and matching native cost.
  const settlement = ledger.settlements.sell;
  const actualProceedsAtoms = settlement.usdcCreditAtoms;
  const actualProceeds = fixed(BigInt(actualProceedsAtoms), 6);
  assert.notEqual(actualProceedsAtoms, reviewTerms.outputAtoms);
  act(`Object.assign(investmentFixture.operation, { summary: { direction: "sell", input: ${JSON.stringify(presentation.display.input)},
    output: ${JSON.stringify(presentation.display.output)} } });
    sessionStorage.setItem("debro-fixture-journal", JSON.stringify(investmentFixture.operation));`);
  act(`Object.assign(investmentFixture.operation, { status: "finalized", stage: "investment-finalized", wasPending: true,
    settlement: { direction: "sell", input: ${JSON.stringify(presentation.display.input)}, output: ${JSON.stringify(actualProceeds)},
      nativeCosts: ${JSON.stringify(fixed(BigInt(settlement.networkLamports), 9))}, additional: null } });
    sessionStorage.setItem("debro-fixture-journal", JSON.stringify(investmentFixture.operation));
    window.dispatchEvent(new Event("online"));`);
  await until(`${modal}?.textContent.includes("Sale complete")`);
  assert.ok(evaluate(`${modal}.textContent`).includes(`Received${actualProceeds} USDC`));
  assert.notEqual(actualProceeds, presentation.display.output);
  // Review and settlement display the same unit-converted network cost:
  // 5,000 lamports at 150 USD/SOL is 0.00075 USDC in both surfaces, computed
  // from the settlement snapshot rather than copied from the review.
  const network = amount(networkUsdcAtoms(settlement.networkLamports), 6);
  assert.equal(evaluate("investmentFixture.lastReview.presentation.costs.network"), network);
  assert.match(evaluate(`${modal}.textContent`), new RegExp(network.replace(".", "\\.") + " USDC", "u"));
  captureBoth("fresh-sell-success", ".investment-completion");
  act(`[...${modal}.querySelectorAll("button")].find(button => button.textContent === "View portfolio").click()`);
  // The position loses exactly the independently observed debit and USDC gains
  // the actual independently observed proceeds, not the quote.
  const remainingShares = BigInt(ledger.holdings.aaplxAtoms) - BigInt(settlement.assetDebitAtoms);
  const remainingDisplay = fixed(remainingShares * BigInt(1003802) / BigInt(1000000), 8);
  const expectedUsdc = fixed(BigInt(ledger.holdings.usdcAtoms) + BigInt(actualProceedsAtoms), 6);
  await until(`location.pathname === "/portfolio" && document.body.textContent.includes(${JSON.stringify(expectedUsdc + " USDC")}) && document.body.textContent.includes(${JSON.stringify(remainingDisplay)})`);
  const observed = assertObservedSettlement({ direction: "sell", holdings: ledger.holdings, settlement });
  assert.equal(BigInt(ledger.holdings.solLamports) - BigInt(observed.after.solLamports), BigInt(settlement.networkLamports),
    "the observed native balance must lose exactly the settlement network lamports");
  const ackKeys = evaluate('Object.keys(localStorage).filter(key => key.startsWith("debro:mainnet:investment:acknowledged:"))');
  assert.equal(ackKeys.length, 1, "the completion dismissal must record one acknowledgement");
  assert.equal(evaluate(`localStorage.getItem(${JSON.stringify(ackKeys[0])})`), "1");
  captureBoth("fresh-sell-portfolio", ".portfolio-invested");
  act('sessionStorage.removeItem("debro-browser-fixture"); sessionStorage.removeItem("debro-fixture-journal");');
  console.log("Passed: fresh Sell review, confirmation, approve/sign/submit dispatch with validated signed bytes, simulated settlement, Sale complete acknowledgement and refreshed portfolio.");
  process.exit(0);
}
if (lifecycle) {
  const ticket = '[...document.querySelectorAll(".ds-ticket")].find(ticket => ticket.getClientRects().length)';
  const outcome = state => `${ticket}?.querySelector('[data-state="${state}"]')?.textContent`;
  function captureBoth(name, selector = ".ds-ticket") {
    for (const [mode, width, height] of [["desktop", 1440, 1000], ["mobile", 390, 844]]) {
      run("viewport", ["--width", String(width), "--height", String(height), ...(mode === "mobile" ? ["--mobile"] : [])]);
      act(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.getClientRects().length).scrollIntoView({block:"center"});`);
      assert.equal(evaluate("document.documentElement.scrollWidth > innerWidth"), false);
      if (name === "checking") {
        assert.equal(evaluate(`(() => {
          const link = ${ticket}.querySelector("a[href='/portfolio']");
          const style = getComputedStyle(link);
          return link.textContent === "View portfolio" && style.color !== style.backgroundColor;
        })()`), true, "the portfolio action must have a visible label");
      }
      capture(`${name}-${mode}`);
    }
    run("viewport", ["--width", "1440", "--height", "1000"]);
  }
  assert.ok(evaluate(`${ticket}.textContent.includes("10.00 USDC")`));
  captureBoth("ticket");
  act('investmentFixture.delayPlanAtoms = "2000000";');
  fill("2");
  await until('investmentFixture.calls.some(call => call.path === "/api/trading/quote" && call.query?.inputAtoms === "2000000")');
  fill("1");
  await until(`${button("Review order")}?.disabled === false`);
  await until('investmentFixture.delayedPlanDelivered === true');
  assert.match(evaluate(`${ticket}.textContent`), /0\.00285079 AAPLx/u);
  assert.doesNotMatch(evaluate(`${ticket}.textContent`), /0\.00570159 AAPLx/u);
  click("Review order");
  await until(`${button("Confirm buy")}?.disabled === false`);
  assert.match(evaluate(`${ticket}.textContent`), /Slippage toleranceAuto \(effective 0%\)/u);
  assert.match(evaluate(`${ticket}.textContent`), /Price impact\+0\.37%/u);
  assert.equal(evaluate("investmentFixture.sdkCalls.length"), 0);
  act('investmentFixture.sdkMode = "success"; investmentFixture.statusFailures = 1;');
  act(`{ const confirm = ${button("Confirm buy")}; confirm.click(); confirm.click(); }`);
  await until(`${outcome("processing")}?.includes("Processing your order") && investmentFixture.operation?.status === "pending"`);
  captureBoth("processing");
  assert.deepEqual(evaluate('investmentFixture.calls.filter(call => ["approve","sign","submit"].includes(call.body?.action)).map(call => call.body.action)'),
    ["approve", "sign", "submit"]);
  assert.equal(evaluate('investmentFixture.sdkCalls[0].showWalletUIs'), false);
  act(`document.querySelector("a[href='/portfolio']").click()`);
  await until('location.pathname === "/portfolio" && document.body.textContent.includes("10 USDC")');
  act('history.back()');
  await until(`${outcome("processing")} || ${outcome("checking")}`);
  act(`investmentFixture.operation.submittedAt = Date.now() - 60_000;
    sessionStorage.setItem("debro-fixture-journal", JSON.stringify(investmentFixture.operation));`);
  run("reload");
  await until(`${outcome("checking")}?.includes("Your order is saved")`);
  captureBoth("checking");
  assert.equal(evaluate('investmentFixture.calls.some(call => ["approve","sign","submit"].includes(call.body?.action))'), false);

  const buySettlement = ledger.settlements.buy;
  act(`Object.assign(investmentFixture.operation, { status: "finalized", stage: "investment-finalized",
    settlement: { direction: "buy", input: "1", output: "0.00287509", scaled: true,
      nativeCosts: ${JSON.stringify(fixed(BigInt(buySettlement.networkLamports) + BigInt(buySettlement.setupLamports), 9))} } });
    sessionStorage.setItem("debro-fixture-journal", JSON.stringify(investmentFixture.operation));
    window.dispatchEvent(new Event("online"));`);
  const modal = 'document.querySelector(".investment-completion[open]")';
  const modalButton = label => `[...${modal}.querySelectorAll("button")].find(button => button.textContent === ${JSON.stringify(label)})`;
  await until(`${modal}?.textContent.includes("Investment complete")`);
  assert.match(evaluate(`${modal}.textContent`), /0\.00287509 AAPLx.*Spent1\.00 USDC/u);
  assert.doesNotMatch(evaluate(`${ticket}.textContent`), /Investment complete/u);
  assert.equal(evaluate(`${modal}.getBoundingClientRect().width <= 400 && ${modal}.contains(document.activeElement)`), true);
  captureBoth("success", ".investment-completion");
  const before = evaluate('investmentFixture.calls.filter(call => call.body?.action === "status").length');
  act('window.dispatchEvent(new Event("online"))');
  assert.equal(evaluate('investmentFixture.calls.filter(call => call.body?.action === "status").length'), before);
  act(`${modalButton("View portfolio")}.click()`);
  await until('location.pathname === "/portfolio" && document.body.textContent.includes("9 USDC") && document.body.textContent.includes("$1.00")');
  const buyObserved = assertObservedSettlement({ direction: "buy", holdings: ledger.holdings, settlement: buySettlement });
  assert.equal(buyObserved.after.usdcAtoms, "9000000");
  assert.equal(buyObserved.after.aaplxAtoms, buySettlement.assetCreditAtoms);
  // The scaled display truncates to whole atoms (the same value the RPC
  // snapshot computes), rather than rounding the floating product.
  assert.equal(String(Math.floor(Number(buySettlement.assetCreditAtoms) * 1.003802)), "287508");
  assert.equal((Number(buySettlement.assetCreditAtoms) * 1.003802 / 1e8).toFixed(8), "0.00287509");
  captureBoth("portfolio", ".portfolio-invested");
  act('document.querySelector("a[href=\'/\']").click()');
  await until('location.pathname === "/" && document.body.textContent.includes("0.00287508")');
  assert.equal(evaluate('investmentFixture.portfolioObservations.some(observation => observation.landed)'), false);
  act('history.back()');
  await until('location.pathname === "/portfolio"');
  act('history.back()');
  await until('location.pathname === "/assets/aaplx" && Boolean(document.querySelector(".ds-ticket input"))');
  assert.match(evaluate('document.querySelector(".detail-activity").textContent'), /0\.00287508/u);
  assert.equal(evaluate(`Boolean(${modal})`), false);
  run("reload");
  await until('investmentFixture.calls.some(call => call.body?.action === "current")');
  assert.equal(evaluate(`Boolean(${modal})`), false);
  act(`investmentFixture.operation.operationId = "00000000-0000-4000-8000-000000000009";
    sessionStorage.setItem("debro-fixture-journal", JSON.stringify(investmentFixture.operation));`);
  run("reload");
  await until('investmentFixture.calls.some(call => call.body?.action === "current")');
  assert.equal(evaluate(`Boolean(${modal})`), false, "historical success is suppressed even without acknowledgement");
  act(`investmentFixture.operation = { operationId: "00000000-0000-4000-8000-000000000007", status: "pending",
    stage: "investment-pending", submittedAt: Date.now(),
    summary: { direction: "sell", input: "0.00287509", output: "1.42" } };
    sessionStorage.setItem("debro-fixture-journal", JSON.stringify(investmentFixture.operation));`);
  // The recovered Sell starts from the balances the finalized Buy left behind,
  // taken from the offline snapshots rather than from the Buy's review fields.
  const postBuyHoldings = applySettlement(ledger.holdings, buySettlement);
  setFixtureHoldings(postBuyHoldings);
  run("reload");
  await until(`${outcome("processing")}?.includes("Processing your order")`);
  const sellSettlement = ledger.settlements.sell;
  act(`Object.assign(investmentFixture.operation, { status: "finalized", stage: "investment-finalized", wasPending: true,
    settlement: { direction: "sell", input: "0.00287509", output: ${JSON.stringify(fixed(BigInt(sellSettlement.usdcCreditAtoms), 6))},
      nativeCosts: ${JSON.stringify(fixed(BigInt(sellSettlement.networkLamports), 9))}, additional: null } });
    sessionStorage.setItem("debro-fixture-journal", JSON.stringify(investmentFixture.operation));
    window.dispatchEvent(new Event("online"));`);
  await until(`${modal}?.textContent.includes("Sale complete")`);
  assert.match(evaluate(`${modal}.textContent`), /0\.00287509 AAPLx.*Received1\.42 USDC/u);
  assert.match(evaluate(`${modal}.textContent`), new RegExp(amount(networkUsdcAtoms(sellSettlement.networkLamports), 6).replace(".", "\\.") + " USDC", "u"));
  captureBoth("sale-success", ".investment-completion");
  run("keypress", ["--key", "Escape"]);
  await until(`!${modal} && document.activeElement === document.querySelector(".ds-ticket input")`);
  act('document.querySelector("a[href=\'/portfolio\']").click()');
  await until('Boolean(document.querySelector(".portfolio-refresh"))');
  assertObservedSettlement({ direction: "sell", holdings: postBuyHoldings, settlement: sellSettlement });

  act('investmentFixture.portfolioFails = true; document.querySelector(".portfolio-refresh").click()');
  await until('document.querySelector(".portfolio-stale")?.getClientRects().length > 0');
  assert.match(evaluate('document.querySelector(".portfolio-invested").textContent'), /Invested value unavailable.*out of date/u);
  assert.match(evaluate('document.querySelector(".portfolio-invested").textContent'), /10\.42 USDC/u);
  act('sessionStorage.removeItem("debro-fixture-journal")');
  await openTicket(true);
  await until(`${outcome("notice")}?.includes("Order expired")`);
  captureBoth("expired");
  click("Back to order");
  await until(`Boolean(${ticket}?.querySelector("input"))`);
  run("reload");
  await until('typeof investmentFixture !== "undefined" && investmentFixture.calls.some(call => call.body?.action === "current")');
  assert.equal(evaluate(`Boolean(${ticket}?.querySelector("input"))`), true);
  // Order settings stay usable on both directions and after failed discovery.
  act('document.querySelectorAll(".ds-ticket [role=radio]")[0].click()');
  const beforeSettings = evaluate("investmentFixture.calls.length");
  fill("1");
  await until(`investmentFixture.calls.length > ${beforeSettings}`);
  act('document.querySelector(".ds-order-settings summary").click()');
  await until('document.querySelector(".ds-order-settings").open === true');
  act(`[...document.querySelectorAll(".ds-order-settings .ds-chip")].find(chip => chip.textContent.trim() === "Custom").click()`);
  await until('document.querySelector(".ds-order-settings__value")?.textContent.includes("1%")');
  act(`[...document.querySelectorAll(".ds-order-settings .ds-chip")].find(chip => chip.textContent.trim() === "2%").click()`);
  await until('document.querySelector(".ds-order-settings__value")?.textContent.includes("2%")');
  assert.match(evaluate('document.querySelector(".ds-order-settings").textContent'), /Higher slippage may result/u);
  assert.equal(evaluate('getComputedStyle(document.querySelector(".ds-ticket__warning")).fontSize'), "13px");
  captureBoth("order-settings", ".ds-order-settings");
  act(`[...document.querySelectorAll(".ds-order-settings .ds-chip")].find(chip => chip.textContent.trim() === "Auto").click()`);
  await until('document.querySelector(".ds-order-settings__value")?.textContent.includes("Auto")');
  act("investmentFixture.failureStatus = 503");
  act(`[...document.querySelectorAll(".ds-order-settings .ds-chip")].find(chip => chip.textContent.trim() === "Custom").click()`);
  await until('document.querySelector(".ds-ticket").textContent.includes("Prices are temporarily unavailable")');
  assert.equal(evaluate('Boolean(document.querySelector(".ds-order-settings"))'), true, "failed discovery keeps settings");
  act("investmentFixture.failureStatus = null;");
  act('sessionStorage.removeItem("debro-browser-fixture"); sessionStorage.removeItem("debro-fixture-journal");');
  console.log("Passed: synthetic purchase and recovered sale modals, historical suppression, navigation, reload, Escape focus restoration, portfolio refresh and expired-order dismissal.");
  process.exit(0);
}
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
  // Keep the delayed failure isolated from the automatic retry so the check
  // observes the stale response, not a retry racing the pause below.
  act('investmentFixture.reviewFailures = [{ status: 422, code: "jupiter_no_route", retryAfterMs: 60_000, delayResponseMs: 2_000 }]');
  await startReview();
  await until('investmentFixture.calls.some(call => call.path === "/api/trading/canary-review")');
  // The ticket can already have left the editable state while the delayed
  // failure is in flight; only clear the amount when the input still exists.
  if (evaluate('Boolean(document.querySelector(".ds-ticket input"))')) fill("");
  await pause(2_200);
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
    ["success", "Processing your order"],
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
    assert.equal(evaluate("investmentFixture.lastSettlement ?? null"), null, `${mode} signing must not apply a settlement`);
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
  // Signing recovery leaves the observed holdings untouched: no debit, credit
  // or network loss is applied until a finalized settlement exists.
  const recoveryObservations = evaluate("investmentFixture.portfolioObservations ?? []");
  assert.ok(recoveryObservations.length > 0);
  assert.ok(recoveryObservations.every(observation => !observation.landed));
  assert.equal(recoveryObservations.at(-1).solLamports, ledger.holdings.solLamports);
  assert.equal(evaluate("investmentFixture.lastSettlement ?? null"), null);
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
  act('window.dispatchEvent(new Event("online"))');
  await until(`!!${button("Decline purchase")}`);
  assert.equal(evaluate(`!!${button("Resume investment")}`), false);
  click("Decline purchase");
  await until('document.querySelector(".ds-ticket").textContent.includes("Any funds converted during preparation remain in your wallet.")');
  assert.equal(evaluate('investmentFixture.calls.filter(call => call.body?.action === "decline").length'), 1);
  console.log("Passed: historical funded operation can be declined from the ticket.");
  process.exit(0);
}
if (canary) {
  click("50%");
  await until(`!${button("Review order")}.disabled`);
  const details = label => `[...document.querySelectorAll(".ds-ticket details")].find(details => details.querySelector("summary").textContent === ${JSON.stringify(label)})`;
  assert.equal(evaluate('investmentFixture.calls.some(call => call.path === "/api/trading/canary-review")'), false);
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
  console.log("Passed: normal ticket scenarios, cost disclosures, sponsored alternative and expiry, exact Sell Max, responsive layout, read-only confirmation, and read-only prices.");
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
assert.equal(evaluate("/Fees covered|Gas fee|Transaction|\\$0\\.00|Swap/u.test(document.querySelector('.ds-ticket').textContent)"), false);
assert.match(evaluate("document.querySelector('.ds-ticket').textContent"), /Slippage tolerance.*Price impact/u);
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

click("Back");
await until('!!document.querySelector(".ds-order-settings")');
act('document.querySelector(".ds-order-settings summary").click()');
await until('document.querySelector(".ds-order-settings").open === true');
assert.match(evaluate("document.querySelector('.ds-order-settings').textContent"), /Automatically optimized by Jupiter/u);
const beforeSettings = evaluate("investmentFixture.calls.length");
act(`[...document.querySelectorAll(".ds-order-settings .ds-chip")].find(chip => chip.textContent.trim() === "Custom").click()`);
await until(`investmentFixture.calls.length > ${beforeSettings}`);
assert.equal(evaluate("investmentFixture.calls.at(-1).body.slippage.bps"), 100);
act(`[...document.querySelectorAll(".ds-order-settings .ds-chip")].find(chip => chip.textContent.trim() === "2%").click()`);
await until("investmentFixture.calls.at(-1).body.slippage.bps === 200");
assert.match(evaluate("document.querySelector('.ds-order-settings').textContent"), /Higher slippage may result/u);
capture("order-settings-desktop");
const afterCustom = evaluate("investmentFixture.calls.length");
act(`[...document.querySelectorAll(".ds-order-settings .ds-chip")].find(chip => chip.textContent.trim() === "Auto").click()`);
await until(`investmentFixture.calls.length > ${afterCustom}`);
assert.equal(evaluate("investmentFixture.calls.at(-1).body.slippage"), undefined);

run("viewport", ["--width", "390", "--height", "844", "--mobile"]);
await until('document.querySelector(".ds-order-settings").open === true');
act('document.querySelector(".ds-order-settings").scrollIntoView({ block: "center" })');
capture("order-settings-mobile");
layoutFits();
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
