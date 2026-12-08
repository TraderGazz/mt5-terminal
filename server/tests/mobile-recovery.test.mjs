import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile,mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {retainMobileAssets} from '../services/retain-mobile-assets.js';
const html=await readFile(new URL('../../client/index.html',import.meta.url),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1].replace('%MODE%','production');
function browser(controller=false){
 const events={},timers=new Map(),swEvents={};let counter=0,reloads=0;
 const elements={root:{innerHTML:'loading',hasChildNodes(){return !!this.innerHTML;}},'terminal-recover':{},'terminal-boot-detail':{}};
 const location={href:'https://example.test/mobile/',origin:'https://example.test',replace(){reloads++;},reload(){reloads++;}};
 const window={location,addEventListener:(name,fn)=>events[name]=fn};
 const navigator={serviceWorker:{controller:controller?{}:null,addEventListener:(name,fn)=>swEvents[name]=fn,register:()=>Promise.resolve({update:()=>Promise.resolve()}),getRegistrations:()=>Promise.resolve([])}};
 vm.runInNewContext(script,{window,navigator,document:{getElementById:id=>elements[id]},URL,Date,Promise,setTimeout:(fn,delay)=>{timers.set(++counter,{fn,delay});return counter;},clearTimeout:id=>timers.delete(id)});
 return {events,swEvents,elements,run:delay=>{for(const t of [...timers.values()])if(t.delay===delay)t.fn();},reloads:()=>reloads};
}
test('startup recovery handles failed scripts, preserves successful renders, and does not reload on first worker installation',async()=>{
 const bad=browser();bad.events.error({target:{tagName:'SCRIPT'}});bad.run(0);
 assert.match(bad.elements.root.innerHTML,/terminal-recover/);
 assert.match(bad.elements['terminal-boot-detail'].textContent,/JavaScript/);
 bad.elements['terminal-recover'].onclick();await new Promise(r=>setImmediate(r));assert.equal(bad.reloads(),1);
 const good=browser();good.events['terminal:ready']();good.run(30000);assert.equal(good.elements.root.innerHTML,'loading');
 good.swEvents.controllerchange();assert.equal(good.reloads(),0);
 const previous=browser(true);previous.swEvents.controllerchange();previous.swEvents.controllerchange();assert.equal(previous.reloads(),1);
});
test('service worker discards cached HTML for JavaScript and stores only valid assets',async()=>{
 const events={};let deleted=0,stored=0,result;
 const cache={match:async()=>new Response('<html>obsolete</html>',{headers:{'content-type':'text/html'}}),delete:async()=>{deleted++;},put:async()=>{stored++;}};
 const self={location:{origin:'https://example.test'},addEventListener:(name,fn)=>events[name]=fn,skipWaiting(){},clients:{claim(){}}};
 vm.runInNewContext(await readFile(new URL('../../client/public/sw.js',import.meta.url),'utf8'),{self,caches:{open:async()=>cache},fetch:async()=>new Response('export default 1',{headers:{'content-type':'application/javascript'}}),URL});
 events.fetch({request:{method:'GET',url:'https://example.test/mobile/assets/old.js',mode:'cors'},respondWith:p=>result=p});
 const response=await result;assert.equal(await response.text(),'export default 1');assert.equal(deleted,1);assert.equal(stored,1);
 cache.put=async()=>{throw Error('Storage quota exceeded');};
 events.fetch({request:{method:'GET',url:'https://example.test/mobile/assets/current.js',mode:'cors'},respondWith:p=>result=p});
 assert.equal(await (await result).text(),'export default 1');
});
test('previous hashed assets survive deployment without replacing the new build',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mobile-assets-'));
 try{
  const old=join(dir,'old'),next=join(dir,'new');for(const p of [old,next])await mkdir(join(p,'assets'),{recursive:true});
  await writeFile(join(old,'assets','old.js'),'old');await writeFile(join(old,'assets','same.js'),'previous');await writeFile(join(next,'assets','same.js'),'new');
  await retainMobileAssets(old,next);assert.equal(await readFile(join(next,'assets','old.js'),'utf8'),'old');assert.equal(await readFile(join(next,'assets','same.js'),'utf8'),'new');
 }finally{await rm(dir,{recursive:true,force:true});}
});
