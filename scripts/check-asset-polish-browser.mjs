import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, copyFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
const page=process.argv[2], dest='docs/evidence/asset-detail-redesign'; mkdirSync(dest,{recursive:true});
function run(cmd,args=[]){const r=JSON.parse(execFileSync('orca',[cmd,'--page',page,...args,'--json'],{encoding:'utf8'}));assert.ok(r.ok,JSON.stringify(r));return r.result;}
function act(s){return run('eval',['--expression',s])} function read(s){return JSON.parse(act(`JSON.stringify(${s})`).result)}
function shot(name){copyFileSync(run('screenshot').path,`${dest}/${name}.png`)}
async function until(s){for(let i=0;i<80;i++){if(read(s))return;await pause(200)}throw Error(`Timed out: ${s}`)}
const cookie=readFileSync('/tmp/debro-xstocks-browser-cookie.txt','utf8').split(';')[0].slice('privy-token='.length);
run('cookie',['set','--name','privy-token','--value',cookie,'--domain','127.0.0.1','--path','/']);
run('goto',['--url','http://127.0.0.1:3199/design-preview/assets/aaplx']);run('wait',['--selector','.detail-research']);
run('viewport',['--width','1440','--height','900']);act('window.scrollTo(0,0)');
const controls=read(`(()=>{const chart=document.querySelector('.detail-chart .ds-segmented'),option=chart.querySelector('[role=radio]'),tab=document.querySelector('.detail-research [role=tab][aria-selected=true]'),ticket=document.querySelector('.ds-ticket .ds-segmented');return {chartHeight:chart.getBoundingClientRect().height,optionHeight:option.getBoundingClientRect().height,chartFont:getComputedStyle(option).fontSize,ticketHeight:ticket.getBoundingClientRect().height,decoration:getComputedStyle(tab.querySelector('span')).textDecorationLine,selected:tab.getAttribute('aria-selected')}})()`);
assert.equal(controls.chartHeight,32);assert.equal(controls.optionHeight,28);assert.equal(controls.chartFont,'13px');assert.equal(controls.ticketHeight,40);assert.equal(controls.decoration,'none');assert.equal(controls.selected,'true');shot('polish-legacy-desktop-header');
act("document.querySelector('.detail-identity .ds-icon-button').focus()");run('keypress',['--key','Tab']);assert.equal(read("document.activeElement.getAttribute('role')"),'tab');
act('window.scrollTo(0,650)');const sticky=read(`(()=>{const c=document.querySelector('.detail-side-column');return {mode:c.dataset.sticky,top:c.getBoundingClientRect().top,header:document.querySelector('.shell-header').getBoundingClientRect().bottom}})()`);assert.equal(sticky.mode,'column');assert.ok(sticky.top>=sticky.header+11);shot('polish-legacy-desktop-sticky');
run('viewport',['--width','1440','--height','600']);await until("document.querySelector('.detail-side-column').dataset.sticky==='ticket'");act("document.querySelector('.detail-activity').scrollIntoView({block:'end'})");await until("Math.abs(document.querySelector('.ds-ticket').getBoundingClientRect().top-68)<2");assert.equal(read("getComputedStyle(document.querySelector('.detail-market')).overflowY"),'auto');shot('polish-ticket-sticky-short');
run('viewport',['--width','1440','--height','480']);await until("document.querySelector('.detail-side-column').dataset.sticky==='none'");assert.equal(read("getComputedStyle(document.querySelector('.ds-ticket')).position"),'static');
run('viewport',['--width','1440','--height','900']);
run('viewport',['--width','390','--height','844']);act('window.scrollTo(0,0)');shot('polish-header-390');act("document.querySelector('.detail-chart').scrollIntoView({block:'start'});window.scrollBy(0,-70)");shot('polish-legacy-chart-390');assert.equal(read('document.documentElement.scrollWidth>innerWidth'),false);
run('viewport',['--width','390','--height','844']);
act("document.querySelector('.ds-ticket').scrollIntoView({block:'center'})");shot('polish-buy-ticket-390');act("[...document.querySelectorAll('[role=radio]')].find(e=>e.textContent==='Sell').click()");shot('polish-sell-ticket-390');
for (const name of ['Open orders','Order history','Trade history']) { act(`[...document.querySelectorAll('.detail-activity [role=tab]')].find(e=>e.textContent===${JSON.stringify(name)}).click()`);act("document.querySelector('.detail-activity').scrollIntoView({block:'center'})");shot(`polish-${name.toLowerCase().replaceAll(' ','-')}-390`); }
run('viewport',['--width','320','--height','844']);act('window.scrollTo(0,0)');shot('polish-header-320');act("document.querySelector('.detail-chart').scrollIntoView({block:'start'});window.scrollBy(0,-70)");shot('polish-legacy-chart-320');assert.equal(read('document.documentElement.scrollWidth>innerWidth'),false);
run('goto',['--url','http://127.0.0.1:3199/design-preview/assets/test27p']);run('wait',['--selector','.detail-chart']);run('viewport',['--width','390','--height','844']);act("document.querySelector('.detail-chart').scrollIntoView({block:'center'})");shot('polish-missing-chart-390');
run('cookie',['delete','--name','privy-token','--url','http://127.0.0.1:3199']);console.log(JSON.stringify({sticky,controls}));
