// Run against the synthetic authenticated server from check-auth-http.mjs --serve-browser.
// Usage: node scripts/check-verified-chart-coverage-browser.mjs <Orca browserPageId>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

const page = process.argv[2];
assert.ok(page, "Pass the Orca browser page ID");
const dir = "docs/evidence/issue-183";
mkdirSync(dir, { recursive: true });
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, "--page", page, ...args, "--json"], { encoding: "utf8", maxBuffer: 2_000_000 }));
  assert.ok(reply.ok, JSON.stringify(reply)); return reply.result;
}
function act(expression) { return run("eval", ["--expression", expression]); }
function read(expression) { return JSON.parse(act(`JSON.stringify(${expression})`).result); }
function capture(name, full = false) { copyFileSync(run(full ? "full-screenshot" : "screenshot").path, `${dir}/${name}.png`); }
async function until(expression) { for (let attempt = 0; attempt < 120; attempt++) { if (read(expression)) return; await pause(250); } throw new Error(`Timed out: ${expression}`); }

const cookie = readFileSync("/tmp/debro-xstocks-browser-cookie.txt", "utf8").split(";")[0].slice("privy-token=".length);
run("cookie", ["set", "--name", "privy-token", "--value", cookie, "--domain", "127.0.0.1", "--path", "/"]);

async function open(asset, width, height = 1000) {
  run("goto", ["--url", `http://127.0.0.1:3199/assets/${asset}?network=mainnet`]);
  run("wait", ["--selector", ".detail-chart"]);
  run("viewport", ["--width", String(width), "--height", String(height), ...(width < 500 ? ["--mobile"] : [])]);
  await until("document.querySelector('.broker-chartFrame')?.getAttribute('aria-busy')==='false' && !!document.querySelector('.broker-widgetHost iframe')");
  await pause(4000);
}

function chartState() {
  return read(`(() => {
    const panel = document.querySelector('.detail-chart');
    const wrapper = document.querySelector('.broker-widgetHost iframe');
    const nested = wrapper?.contentDocument?.querySelector('iframe');
    const url = nested ? new URL(nested.src) : null;
    return {
      text: panel?.innerText || '',
      symbol: url && JSON.parse(decodeURIComponent(url.hash.slice(1))).symbol,
      origin: url?.origin,
      wrapperScripts: wrapper?.contentDocument?.scripts.length,
      wrapperSandbox: wrapper?.getAttribute('sandbox'),
      widgetSandbox: nested?.getAttribute('sandbox'),
      referrerPolicies: [wrapper?.referrerPolicy, nested?.referrerPolicy],
      noOverflow: document.documentElement.scrollWidth <= innerWidth,
      sourceOptions: [...panel.querySelectorAll('[role=radio]')].map(element => element.textContent),
    };
  })()`);
}

const results = [];
for (const [asset, tokenSymbol, underlyingSymbol] of [
  ["amdx", "KRAKEN:AMDXUSD", "NASDAQ:AMD"],
  ["amznx", "KRAKEN:AMZNXUSD", "NASDAQ:AMZN"],
  ["brk.bx", "KRAKEN:BRKBXUSD", "NYSE:BRK.B"],
  ["kox", "KRAKEN:KOXUSD", "NYSE:KO"],
]) {
  await open(asset, 1440);
  const state = chartState();
  assert.ok(state.text.includes(`xStock chart · ${tokenSymbol}`), `${asset}: ${state.text}`);
  assert.equal(state.symbol, tokenSymbol);
  assert.ok(state.text.includes("Underlying chart — not the xStock token") === false);
  assert.deepEqual(state.sourceOptions, ["xStock", "Underlying"]);
  assert.equal(state.origin, "https://www.tradingview-widget.com");
  assert.equal(state.wrapperScripts, 0);
  assert.equal(state.wrapperSandbox, "allow-scripts allow-same-origin");
  assert.equal(state.widgetSandbox, "allow-scripts allow-same-origin");
  assert.deepEqual(state.referrerPolicies, ["no-referrer", "no-referrer"]);
  assert.equal(state.noOverflow, true);
  capture(`token-${asset}-1440`, true);
  results.push({ asset, width: 1440, chart: tokenSymbol, underlying: underlyingSymbol, sandbox: "preserved" });
}

await open("amdx", 390, 844);
const mobile = chartState();
assert.ok(mobile.text.includes("xStock chart · KRAKEN:AMDXUSD"));
assert.equal(mobile.noOverflow, true);
assert.equal(mobile.wrapperScripts, 0);
capture("token-amdx-390", true);
results.push({ asset: "amdx", width: 390, chart: "KRAKEN:AMDXUSD", noOverflow: true, sandbox: "preserved" });

await open("max", 1440);
const mastercard = chartState();
assert.ok(mastercard.text.includes("Underlying chart — not the xStock token · NYSE:MA"), mastercard.text);
assert.equal(mastercard.symbol, "NYSE:MA");
assert.deepEqual(mastercard.sourceOptions, []);
capture("underlying-max-1440", true);
results.push({ asset: "max", width: 1440, chart: "NYSE:MA", token: "documented-provider-absence", sourceSwitch: "hidden" });

await open("sheinx", 390, 844);
const shein = chartState();
assert.ok(shein.text.includes("Underlying chart — not the xStock token · HKEX:625"), shein.text);
assert.equal(shein.symbol, "HKEX:625");
assert.equal(shein.noOverflow, true);
capture("underlying-sheinx-390", true);
results.push({ asset: "sheinx", width: 390, chart: "HKEX:625", token: "documented-provider-absence", noOverflow: true });

await open("aaplx", 1440);
assert.ok(chartState().text.includes("xStock chart · KRAKEN:AAPLXUSD"));
act("[...document.querySelectorAll('[role=radio]')].find(element => element.textContent === 'Underlying').click()");
await until("document.querySelector('.broker-widgetHost iframe') && JSON.parse(decodeURIComponent(new URL(document.querySelector('.broker-widgetHost iframe').contentDocument.querySelector('iframe').src).hash.slice(1))).symbol === 'NASDAQ:AAPL'");
const appleUnderlying = chartState();
assert.ok(appleUnderlying.text.includes("Underlying chart — not the xStock token · NASDAQ:AAPL"), appleUnderlying.text);
capture("underlying-aaplx-1440", true);
results.push({ asset: "aaplx", width: 1440, chart: "NASDAQ:AAPL", sourceSwitch: "token-to-underlying" });

writeFileSync(`${dir}/browser-checks.json`, JSON.stringify({ results, reviewedOn: new Date().toISOString().slice(0, 10) }, null, 2) + "\n");
console.log(`Verified chart browser checks passed for ${results.length} representative desktop/mobile states.`);
