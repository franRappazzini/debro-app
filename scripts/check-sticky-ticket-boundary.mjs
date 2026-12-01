// Run against the isolated synthetic server from check-auth-http.mjs --serve-browser.
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import assert from "node:assert/strict";
const page = process.argv[2]; assert.ok(page);
const dir = "docs/evidence/asset-detail-redesign";
function run(cmd, args = []) { const result = JSON.parse(execFileSync("orca", [cmd, "--page", page, ...args, "--json"], { encoding: "utf8" })); assert.ok(result.ok, JSON.stringify(result)); return result.result; }
function act(source) { return run("eval", ["--expression", source]); }
function read(source) { return JSON.parse(act(`JSON.stringify(${source})`).result); }
function capture(name) { copyFileSync(run("screenshot").path, `${dir}/${name}.png`); }
async function until(expression) { for (let i = 0; i < 80; i++) { if (read(expression)) return; await pause(150); } throw Error(`Timed out: ${expression}`); }
const cookie = readFileSync("/tmp/debro-xstocks-browser-cookie.txt", "utf8").split(";")[0].slice("privy-token=".length);
run("cookie", ["set", "--name", "privy-token", "--value", cookie, "--domain", "127.0.0.1", "--path", "/"]);
run("goto", ["--url", "http://127.0.0.1:3199/design-preview/assets/aaplx"]);
run("wait", ["--selector", ".detail-research"]);
run("viewport", ["--width", "1440", "--height", "600"]);
await until("document.querySelector('.detail-side-column').dataset.sticky==='ticket'");
act("window.scrollTo(0,0)");
const gap = read("document.querySelector('.detail-market').getBoundingClientRect().top - document.querySelector('.ds-ticket').getBoundingClientRect().bottom");
assert.ok(Math.abs(gap - 12) < 1, `Market should follow the ticket with a 12px gap: ${gap}`);
act("document.querySelector('.detail-activity').scrollIntoView({block:'end'})");
await until("document.querySelector('.detail-activity').getBoundingClientRect().top < innerHeight && document.querySelector('.detail-side-column').dataset.ticketCanStick==='false'");
const position = read(`(()=>{const ticket=document.querySelector('.ds-ticket').getBoundingClientRect(), activity=document.querySelector('.detail-activity').getBoundingClientRect(), header=document.querySelector('.shell-header').getBoundingClientRect(),market=document.querySelector('.detail-market').getBoundingClientRect();return {ticketTop:ticket.top,ticketBottom:ticket.bottom,activityTop:activity.top,headerBottom:header.bottom,marketTop:market.top,marketBottom:market.bottom}})()`);
const overlapPx = Math.max(0, Math.min(position.ticketBottom, position.marketBottom) - Math.max(position.ticketTop, position.marketTop));
assert.equal(overlapPx, 0, JSON.stringify(position));
assert.equal(read("getComputedStyle(document.querySelector('.ds-ticket')).position"), "static");
capture("polish-ticket-activity-boundary-600");
// Simulate a longer activity panel without changing production content, so the
// natural page can scroll far enough for Market info to leave the sticky area.
act("document.querySelector('.detail-activity').style.minHeight='800px'; window.scrollTo(0,window.scrollY + document.querySelector('.detail-market').getBoundingClientRect().bottom - 67)");
await until("document.querySelector('.detail-side-column').dataset.ticketCanStick==='true' && document.querySelector('.detail-market').getBoundingClientRect().bottom <= 68");
const resumed = read("({top:document.querySelector('.ds-ticket').getBoundingClientRect().top,header:document.querySelector('.shell-header').getBoundingClientRect().bottom,marketBottom:document.querySelector('.detail-market').getBoundingClientRect().bottom})");
assert.ok(Math.abs(resumed.top - resumed.header - 12) < 2, JSON.stringify(resumed));
capture("polish-ticket-resumed-fixture-600");
run("viewport", ["--width", "1440", "--height", "480"]);
await until("document.querySelector('.detail-side-column').dataset.sticky==='none'");
assert.equal(read("getComputedStyle(document.querySelector('.ds-ticket')).position"), "static");
run("cookie", ["delete", "--name", "privy-token", "--url", "http://127.0.0.1:3199"]);
console.log(JSON.stringify({gap,position,overlapPx,resumed,normalFlowWhenTicketDoesNotFit:true}));
