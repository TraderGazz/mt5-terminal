import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile,mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {retainMobileAssets} from '../services/retain-mobile-assets.js';
const html=await readFile(new URL('../../client/index.html',import.meta.url),'utf8');
assert.ok(html.indexOf('<script>') < html.indexOf('</head>'), 'worker retirement must precede Vite-injected styles that a stale worker can stall');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1].replace('%MODE%','production');
function browser(controller=false){
 const events={},timers=new Map(),swEvents={};let counter=0,reloads=0;
 const elements={root:{innerHTML:'loading',hasChildNodes(){return !!this.innerHTML;}},'terminal-recover':{},'terminal-boot-detail':{}};
 const location={href:'https://example.test/mobile/',origin:'https://example.test',replace(){reloads++;},reload(){reloads++;}};
 const window={location,addEventListener:(name,fn)=>events[name]=fn};
 const navigator={serviceWorker:{controller:controller?{}:null,addEventListener:(name,fn)=>swEvents[name]=fn,getRegistration:()=>Promise.resolve(controller?{unregister:()=>Promise.resolve(true)}:null),getRegistrations:()=>Promise.resolve([])}};
 vm.runInNewContext(script,{window,navigator,document:{getElementById:id=>elements[id]},URL,Date,Promise,setTimeout:(fn,delay)=>{timers.set(++counter,{fn,delay});return counter;},clearTimeout:id=>timers.delete(id)});
 return {events,swEvents,elements,run:delay=>{for(const t of [...timers.values()])if(t.delay===delay)t.fn();},reloads:()=>reloads};
}
test('startup recovery handles failed scripts, preserves successful renders, and does not reload on first worker installation',async()=>{
 const bad=browser();bad.events.error({target:{tagName:'SCRIPT'}});bad.run(0);
 assert.match(bad.elements.root.innerHTML,/terminal-recover/);
 assert.match(bad.elements['terminal-boot-detail'].textContent,/JavaScript/);
 bad.elements['terminal-recover'].onclick();await new Promise(r=>setImmediate(r));assert.equal(bad.reloads(),1);bad.run(2000);assert.equal(bad.reloads(),1);
 const good=browser();good.events['terminal:ready']();good.run(30000);assert.equal(good.elements.root.innerHTML,'loading');
 good.swEvents.controllerchange();assert.equal(good.reloads(),0);
 const previous=browser(true);previous.swEvents.controllerchange();previous.swEvents.controllerchange();assert.equal(previous.reloads(),1);
 const stuck=browser(true);await new Promise(r=>setImmediate(r));assert.equal(stuck.reloads(),1);
});
test('retirement worker takes control and unregisters without touching CacheStorage or intercepting requests',async()=>{
 const events={};let claimed=0,unregistered=0,promise,skipped=0;
 const self={addEventListener:(name,fn)=>events[name]=fn,skipWaiting(){skipped++;},clients:{claim:async()=>{claimed++;}},registration:{unregister:async()=>{unregistered++;}}};
 const caches=new Proxy({},{get(){throw Error('CacheStorage must not be used');}});
 vm.runInNewContext(await readFile(new URL('../../client/public/sw.js',import.meta.url),'utf8'),{self,caches});
 events.install({});events.activate({waitUntil:p=>promise=p});await promise;
 assert.equal(skipped,1);assert.equal(claimed,1);assert.equal(unregistered,1);assert.equal(events.fetch,undefined);
});
test('previous hashed assets survive deployment without replacing the new build',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mobile-assets-'));
 try{
  const old=join(dir,'old'),next=join(dir,'new');for(const p of [old,next])await mkdir(join(p,'assets'),{recursive:true});
  await writeFile(join(old,'assets','old.js'),'old');await writeFile(join(old,'assets','same.js'),'previous');await writeFile(join(next,'assets','same.js'),'new');
  await retainMobileAssets(old,next);assert.equal(await readFile(join(next,'assets','old.js'),'utf8'),'old');assert.equal(await readFile(join(next,'assets','same.js'),'utf8'),'new');
 }finally{await rm(dir,{recursive:true,force:true});}
});
