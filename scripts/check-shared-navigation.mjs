import { execFileSync } from 'node:child_process';
import { writeFileSync, copyFileSync } from 'node:fs';
const [page, label = 'before'] = process.argv.slice(2);
const cli = process.env.ORCA_CLI_COMMAND || 'orca';
const run = (cmd,args=[]) => { const r=JSON.parse(execFileSync(cli,[cmd,'--page',page,...args,'--json'],{encoding:'utf8'})); if(!r.ok) throw Error(JSON.stringify(r)); return r.result; };
const evaluate = expression => JSON.parse(run('eval',['--expression',`(async()=>JSON.stringify(await (${expression})))()`]).result);
const routes=['/design-preview/portfolio','/design-preview/discover','/design-preview','/design-preview/assets/aaplx','/design-preview/discover','/design-preview/portfolio','/design-preview','/design-preview/assets/aaplx'];
const results=[];
for(const route of routes){
 results.push(evaluate(`new Promise(resolve=>{const started=performance.now();let skeletonFrames=0;let done=false; const previous=document.querySelector('main'); const resources=performance.getEntriesByType('resource').length; const observe=()=>{if(document.querySelector('.broker-pageSkeleton,.broker-skeleton,[aria-busy="true"]'))skeletonFrames++;if(!done)requestAnimationFrame(observe)}; requestAnimationFrame(observe);let link=[...document.querySelectorAll('a[href]')].find(a=>a.getAttribute('href')===${JSON.stringify(route)});if(!link){link=document.createElement('a');link.href=${JSON.stringify(route)};document.body.append(link);resolve({route:${JSON.stringify(route)},error:'link unavailable'});done=true;return;}link.click();const timer=setInterval(()=>{if(location.pathname===${JSON.stringify(route)}&&document.querySelector('main')!==previous&&document.querySelector('main h1')&&!document.querySelector('main [aria-busy="true"]')){clearInterval(timer);done=true;resolve({route:location.pathname,ms:Math.round(performance.now()-started),skeletonFrames,requests:performance.getEntriesByType('resource').slice(resources).map(r=>new URL(r.name).pathname).filter(p=>p.startsWith('/api/')||p.startsWith('/design-preview'))});}},16);setTimeout(()=>{if(!done){clearInterval(timer);done=true;resolve({route:location.pathname,timeout:true,skeletonFrames});}},15000);})`));
}
for(const width of [1280,390]){run('viewport',['--width',String(width),'--height','844',...(width===390?['--mobile']:[])]);copyFileSync(run('screenshot').path,`docs/evidence/shared-data/${label}-${width}.png`);}
writeFileSync(`docs/evidence/shared-data/${label}.json`,JSON.stringify(results,null,2)+'\n');
console.log(JSON.stringify(results));
