// Run against check-auth-http.mjs --skip-build --serve-browser (synthetic credentials only).
// Usage: node scripts/check-not-found-browser.mjs <Orca browserPageId>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const page = process.argv[2];
assert.ok(page, "Pass an Orca browser page ID");
const origin = "http://127.0.0.1:3199";
const directory = "docs/evidence/auth-404-redesign";
mkdirSync(directory, { recursive: true });
function run(command, args = []) {
  const reply = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || "orca", [command, ...args, "--page", page, "--json"], { encoding: "utf8" }));
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.result;
}
function evaluate(expression) { return JSON.parse(run("eval", ["--expression", `JSON.stringify(${expression})`]).result); }
function goto(path) { run("goto", ["--url", origin + path]); }
function inspect() {
  return evaluate(`(() => {
    const main = document.querySelector('.not-found-content');
    const logo = document.querySelector('.not-found-logo');
    const number = document.querySelector('.not-found-number');
    const link = document.querySelector('.not-found a');
    return {
      title: document.title, text: main.innerText,
      width: innerWidth, height: innerHeight,
      main: main.getBoundingClientRect().toJSON(), logo: logo.getBoundingClientRect().toJSON(),
      pageHeight: document.documentElement.scrollHeight,
      number: getComputedStyle(number).fontSize, heading: getComputedStyle(document.querySelector('h1')).fontSize,
      link: { text: link.textContent, href: link.getAttribute('href'), decoration: getComputedStyle(link).textDecorationLine },
      controls: document.querySelectorAll('a,button,input,select,textarea,[tabindex]').length,
      navigation: document.querySelectorAll('header,nav,footer,.skip-link,.broker-shell').length,
      overflow: document.documentElement.scrollWidth > innerWidth,
      background: getComputedStyle(document.querySelector('.not-found')).backgroundColor,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      focusRule: [...document.styleSheets].flatMap(s => [...s.cssRules]).some(r => r.selectorText === '.not-found a:focus-visible' && r.style.outline === '3px solid var(--ds-color-focus)')
    };
  })()`);
}
function check(result, short = false) {
  assert.equal(result.title, "Page not found | DeBro");
  assert.match(result.text, /404\s+Page not found\s+The page you're looking for doesn't exist\.\s+You can return to the homepage\./u);
  assert.equal(result.controls, 1);
  assert.equal(result.navigation, 0);
  assert.equal(result.overflow, false);
  assert.ok(Math.abs(result.main.x + result.main.width / 2 - result.width / 2) < 1);
  assert.ok(Math.abs(result.main.y + result.main.height / 2 - result.logo.top / 2) < 1);
  assert.ok(result.main.bottom < result.logo.top);
  if (short) assert.ok(result.pageHeight >= result.height, "short viewports may scroll but content and logo must not overlap");
  assert.ok(Math.abs(result.logo.x + result.logo.width / 2 - result.width / 2) < 1);
  const mobile = result.width < 640;
  assert.equal(result.number, mobile ? "96px" : "144px");
  assert.equal(result.heading, "24px");
  assert.equal(result.logo.width, mobile ? 80 : 96);
  if (!short) assert.equal(result.height - result.logo.bottom, mobile ? 24 : 32);
  assert.deepEqual(result.link, { text: "homepage", href: "/design-preview", decoration: "underline" });
  assert.ok(result.focusRule);
}
const results = [];
run("cookie", ["delete", "--name", "privy-token", "--url", origin]);
for (const path of ["/missing-404-check", "/missing-404-check/nested", "/design-preview/missing-404-check", "/design-preview/assets/missing-404-check"]) {
  goto(path);
  const result = inspect();
  check(result);
  results.push({ path, authentication: "none", ...result });
}
goto("/missing-404-check");
for (const [name, width, height] of [["desktop", 1440, 900], ["tablet", 768, 1024], ["mobile", 390, 844], ["narrow", 320, 568], ["short", 320, 280]]) {
  run("viewport", ["--width", String(width), "--height", String(height), ...(width < 640 ? ["--mobile"] : [])]);
  const result = inspect();
  check(result, name === "short");
  results.push({ viewport: name, ...result });
  copyFileSync(run(name === "short" ? "full-screenshot" : "screenshot").path, `${directory}/${name}.png`);
}
for (const scheme of ["dark", "light"]) {
  run("set", ["media", "--color-scheme", scheme]);
  const result = inspect(); check(result, true);
  assert.equal(result.colorScheme, "light", "Preserve the application's light-only theme");
  results.push({ osScheme: scheme, ...result });
}
run("viewport", ["--width", "1440", "--height", "900"]);
run("snapshot");
run("keypress", ["--key", "Tab"]);
assert.equal(evaluate("document.activeElement.textContent"), "homepage");
assert.equal(evaluate("getComputedStyle(document.activeElement).outlineColor"), "rgb(49, 95, 189)");
run("keypress", ["--key", "Enter"]);
assert.equal(evaluate("location.pathname"), "/login");
results.push({ keyboardHomeUnauthenticated: "pass: Tab + Enter reaches existing login route" });
// These are generated local-only fixtures verified by the official SDK, never live user cookies.
const cookie = readFileSync("/tmp/debro-xstocks-browser-cookie.txt", "utf8").split(";")[0].slice("privy-token=".length);
run("cookie", ["set", "--name", "privy-token", "--value", cookie, "--domain", "127.0.0.1", "--path", "/"]);
for (const path of ["/missing-404-check", "/missing-404-check/nested", "/design-preview/assets/missing-404-check"]) {
  goto(path);
  const result = inspect(); check(result);
  results.push({ path, authentication: "synthetic server-verified session", ...result });
}
run("snapshot");
run("keypress", ["--key", "Tab"]);
assert.equal(evaluate("document.activeElement.textContent"), "homepage");
assert.equal(evaluate("getComputedStyle(document.activeElement).outlineColor"), "rgb(49, 95, 189)");
run("keypress", ["--key", "Enter"]);
assert.equal(evaluate("location.pathname"), "/design-preview");
results.push({ keyboardHomeAuthenticated: "pass: Tab + Enter reaches canonical home; live Privy readiness remains untested" });
run("cookie", ["delete", "--name", "privy-token", "--url", origin]);
goto("/missing-404-check");
writeFileSync(`${directory}/browser-results.json`, JSON.stringify(results, null, 2) + "\n");
console.log(`${results.length} browser scenarios passed; screenshots and geometry saved to ${directory}.`);
