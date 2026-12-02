// Run against the synthetic app from scripts/serve-discover-fixture.mjs.
// Use the authenticated synthetic Orca page after setting its fixture cookie.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";

const page = process.argv[2];
assert.ok(page, "Pass the synthetic Orca page ID");
const orca = process.env.ORCA_CLI_COMMAND || "orca";
const origin = "http://127.0.0.1:3199";
const directory = "docs/evidence/jupiter-spot-quotes/c2";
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
function quoteFixture(asset, usdc) {
  function decimalAmount(atoms, decimals) {
    const digits = String(atoms).padStart(decimals + 1, "0");
    return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`.replace(/\.?0+$/u, "");
  }
  const nativeFetch = window.fetch.bind(window);
  const fixture = { calls: [], duration: 15_000, outputDelta: BigInt(0), failureStatus: null };
  window.investmentFixture = fixture;
  window.fetch = (input, options) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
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
run("goto", ["--url", origin + "/assets/aaplx?network=mainnet"]);
run("viewport", ["--width", "1440", "--height", "1000"]);
await until("!!document.querySelector('.ds-ticket input')");
assert.equal(evaluate("document.hidden"), false);
act(`(${quoteFixture.toString()})(${JSON.stringify(asset)},${JSON.stringify(usdc)})`);
act('document.querySelector(".detail-identity button[aria-label=Refresh]").click()');
await until('!!document.querySelector(".ds-ticket img")');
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
assert.equal(evaluate("document.querySelector('.ds-ticket').textContent.includes('0.1%Indicative rate')"), true);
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
await until(`!!${button("Refresh price")}`);
assert.equal(evaluate("investmentFixture.calls.length"), 4);
act("investmentFixture.duration = 5000; investmentFixture.outputDelta = BigInt(1000)");
click("Refresh price");
await until("document.querySelector('.ds-ticket').textContent.includes('Price updated')");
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
