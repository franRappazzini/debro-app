// Run on the synthetic authenticated AAPLx page served by serve-discover-fixture.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const page = process.argv[2];
assert.ok(page, "Pass the synthetic Orca page ID");
const orca = process.env.ORCA_CLI_COMMAND || "orca";
function evaluate(expression) {
  const result = JSON.parse(execFileSync(orca, ["eval", "--page", page, "--expression",
    `JSON.stringify(${expression})`, "--json"], { encoding: "utf8" }));
  assert.ok(result.ok, result.error?.code);
  return JSON.parse(result.result.result);
}

const result = evaluate(`(() => {
  const wrapper = document.querySelector('.broker-widgetHost iframe');
  const nested = wrapper?.contentDocument?.querySelector('iframe');
  const url = nested ? new URL(nested.src) : null;
  let inaccessible = false;
  try { void nested.contentWindow.document; } catch (error) { inaccessible = error.name === 'SecurityError'; }
  return {
    bootstrapCount: [...document.scripts].filter(script => script.src.includes('tradingview')).length,
    wrapperScripts: wrapper?.contentDocument?.scripts.length,
    wrapperPolicy: wrapper?.contentDocument?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content,
    wrapperSandbox: wrapper?.getAttribute('sandbox'),
    widgetSandbox: nested?.getAttribute('sandbox'),
    referrerPolicies: [wrapper?.referrerPolicy, nested?.referrerPolicy],
    isolated: nested?.contentDocument === null && inaccessible,
    widgetOrigin: url?.origin,
    widgetSymbol: url && JSON.parse(decodeURIComponent(url.hash.slice(1))).symbol,
    pageLeak: url && Object.hasOwn(JSON.parse(decodeURIComponent(url.hash.slice(1))), 'page-uri'),
  };
})()`);
assert.deepEqual(result, {
  bootstrapCount: 0,
  wrapperScripts: 0,
  wrapperPolicy: "default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'none'; style-src 'unsafe-inline'; frame-src https://www.tradingview-widget.com",
  wrapperSandbox: "allow-scripts allow-same-origin",
  widgetSandbox: "allow-scripts allow-same-origin",
  referrerPolicies: ["no-referrer", "no-referrer"],
  isolated: true,
  widgetOrigin: "https://www.tradingview-widget.com",
  widgetSymbol: "KRAKEN:AAPLXUSD",
  pageLeak: false,
});
console.log("TradingView stayed in its cross-origin sandbox on the authenticated AAPLx page.");
