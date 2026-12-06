import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectPrimaryConfig,maintenanceConfig,primarySiteConfig} from '../services/site-local-cutover-config.js';
import {assertAccount,assertPositions,assertFingerprints,comparisonTables,databaseFingerprint} from '../services/site-local-cutover-check.js';
const config=`server {
 server_name mt5-alfatrader.ru www.mt5-alfatrader.ru;
 location /api/ { proxy_pass http://127.0.0.1:4000/api/; }
 listen 443 ssl;
 ssl_certificate /etc/letsencrypt/live/mt5-alfatrader.ru/fullchain.pem;
}
server {
 listen 80;
 server_name mt5-alfatrader.ru www.mt5-alfatrader.ru;
 return 301 https://$host$request_uri;
}
`;
test('cutover replaces all primary surfaces and preserves certificate and HTTP redirect',()=>{
 const rewritten=primarySiteConfig(config,{readOnly:true});
 assert.ok(rewritten.endsWith(config.slice(config.indexOf('listen 443 ssl;'))));
 for(const prefix of ['api/','mobile/','pc/','ws'])assert.ok(rewritten.includes('proxy_pass http://127.0.0.1:4005/'+prefix));
 assert.ok(!rewritten.includes(':4000'));
 assert.ok(rewritten.includes('try_files /index.html =404;'));
 assert.ok(!rewritten.includes('return 302 /mobile/trade')); 
 assert.ok(rewritten.includes('favicon\\.png'));
 assert.match(rewritten,/if \(\$request_method = POST\) \{ return 503;/);
 assert.ok(!primarySiteConfig(config).includes('$request_method'));
 assert.match(maintenanceConfig(config),/Retry-After 60 always/);
 assert.throws(()=>inspectPrimaryConfig(config.replaceAll('mt5-alfatrader.ru','other.ru')));
});
test('financial and position checks stop on any meaningful divergence',()=>{
 const account=Object.fromEntries(['balance','equity','margin','freeMargin','marginLevel','floatingProfit'].map(k=>[k,100]));
 assertAccount(account,{...account,balance:100.01},'unit');
 assert.throws(()=>assertAccount(account,{...account,balance:100.02},'unit'));
 assert.throws(()=>assertAccount(account,{...account,balance:null},'unit'));
 const p=[{id:1,symbol:'EURUSDrfd',volume:1,type:'buy'}];
 assertPositions(p,p,'unit');assert.throws(()=>assertPositions(p,[{...p[0],volume:2}],'unit'));
 const a=Object.fromEntries(comparisonTables.map(t=>[t,{rows:1,hash:'same'}]));
 assertFingerprints(a,a);assert.throws(()=>assertFingerprints(a,{...a,trades:{rows:1,hash:'changed'}}),/trades/);
});
test('database fingerprint uses only fixed table names and read-only statements',async()=>{
 const statements=[];
 const client={query:async(sql,args)=>{statements.push(sql);return {rows:sql.startsWith('SELECT to_regclass')?[{present:true}]:[{data:{id:1,balance:'100.00'}}]};}};
 const a=await databaseFingerprint(client);assert.equal(a.trades.rows,1);
 assert.ok(statements.every(s=>s.startsWith('SELECT ')));
 assert.deepEqual(a,await databaseFingerprint(client));
});

import {runPrimaryCutover,waitForNginxRoute} from '../services/site-local-cutover-flow.js';
test('cutover order keeps writes blocked through verification and restores failures before release',async()=>{
 const order=[];const steps={};
 for(const name of ['preflight','maintenance','freezeAndBackup','readOnly','verify','saveStartup','complete','rollback'])steps[name]=async()=>{order.push(name);};
 steps.release=async mark=>{order.push('release');mark();};
 await runPrimaryCutover(steps);assert.deepEqual(order,['preflight','maintenance','freezeAndBackup','readOnly','verify','saveStartup','release','complete']);
 for(const failing of ['preflight','maintenance','freezeAndBackup','readOnly','verify','saveStartup']){
  order.length=0;const bad={...steps,[failing]:async()=>{order.push(failing);throw Error('test failure');}};
  await assert.rejects(runPrimaryCutover(bad));
  assert.equal(order.includes('release'),false);
  assert.equal(order.includes('rollback'),failing!=='preflight');
 }
});
test('ambiguous release and post-release failures never restore a stale financial book',async()=>{
 const steps=Object.fromEntries(['preflight','maintenance','freezeAndBackup','readOnly','verify','saveStartup','complete'].map(n=>[n,async()=>{}]));
 let rollback=false;steps.rollback=async()=>{rollback=true;};
 steps.release=async mark=>{mark();throw Error('reload outcome unknown');};
 await assert.rejects(runPrimaryCutover(steps),e=>e.publicWritesMayBeEnabled===true);
 assert.equal(rollback,false);
 steps.release=async mark=>mark();steps.complete=async()=>{throw Error('journal failure');};
 await assert.rejects(runPrimaryCutover(steps),e=>e.publicWritesMayBeEnabled===true);
 assert.equal(rollback,false);
});

test('Nginx readiness waits through old maintenance workers and requires the expected route and status',async()=>{
 let attempts=0;
 const probes=['HTTP/1.1 503 Service Unavailable\r\nX-Terminal-Route: maintenance-20261206\r\nstatus:503','HTTP/1.1 200 OK\r\nX-Terminal-Route: site-local-readonly-20261206\r\nstatus:200'];
 await waitForNginxRoute(()=>probes[attempts++],'readonly',{attempts:2,pause:async()=>{}});
 assert.equal(attempts,2);
 await assert.rejects(waitForNginxRoute(()=>probes[0],'readonly',{attempts:2,pause:async()=>{}}),/did not activate readonly/);
 await assert.rejects(waitForNginxRoute(()=>'X-Terminal-Route: site-local-readonly-20261206\r\nstatus:503','readonly',{attempts:1}),/did not activate/);
 await waitForNginxRoute(()=>'status:200','original',{attempts:1});
 const readonly=primarySiteConfig(config,{readOnly:true}),opened=primarySiteConfig(config);
 assert.match(readonly,/X-Terminal-Route site-local-readonly-20261206 always/);
 assert.match(opened,/X-Terminal-Route site-local-open-20261206 always/);
 assert.match(maintenanceConfig(config),/X-Terminal-Route maintenance-20261206 always/);
});
