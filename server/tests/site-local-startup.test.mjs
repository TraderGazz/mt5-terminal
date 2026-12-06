import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=(await readFile(new URL('../scripts/configure-site-local-startup.mjs',import.meta.url),'utf8')).replace(/^import .*;$/gm,'');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;

test('startup repair preserves bind script, enables EA, disables broker trading and saves PM2 only after recovery',async()=>{
 const script='/root/mt5-account-test/test-start.sh',profile='/root/mt5-account-test/profile-wine11';
 const files=new Map([[script,'#!/bin/bash\nwine "$WINEPREFIX/drive_c/Program Files/MetaTrader 5 Alfa-Forex/terminal64.exe" /portable &\nwait\n']]);
 const calls=[];
 const exec=(cmd,args)=>{
  calls.push([cmd,...args]);
  if(cmd==='docker'&&args[0]==='inspect'&&args[1]!=='-f')return JSON.stringify([{Mounts:[{Source:script,Destination:'/test-start.sh'},{Source:profile,Destination:'/root/.mt5'}]}]);
  if(cmd==='docker'&&args[1]==='-f')return '172.17.0.2';
  if(cmd==='pm2'&&args[0]==='jlist')return JSON.stringify([{name:'mt5-site-local-review',pm2_env:{SITE_LOCAL_DATABASE:'terminal_migration_test_site_unit'}}]);
  return '';
 };
 const read=async p=>{if(!files.has(p))throw Object.assign(Error('Missing'),{code:'ENOENT'});return files.get(p);};
 const copy=async(a,b)=>files.set(b,await read(a));
 const fetch=async url=>({ok:true,json:async()=>url.includes('8890')?{login:2000138707}:{marketClosed:true}});
 await new AsyncFunction('readFile','writeFile','mkdir','copyFile','access','execFileSync','isIP','fetch','console','setTimeout',source)(read,async(p,v)=>files.set(p,v),async()=>{},copy,async()=>{},exec,()=>true,fetch,{log(){},error(){}},fn=>fn());
 assert.ok(files.get(script).includes("'/config:C:\\quote-provider-start.ini'"));
 const ini=files.get(profile+'/drive_c/quote-provider-start.ini');
 assert.match(ini,/\[StartUp\]\r\nExpert=SocketBridgeEA/);
 assert.match(ini,/AllowLiveTrading=0/);
 assert.ok(calls.some(c=>c[0]==='pm2'&&c[1]==='save'));
 assert.ok(calls.filter(c=>c[0]==='docker'&&c[1]==='restart').every(c=>c[2]==='mt5-account-test-display'));
 assert.ok(calls.filter(c=>c[0]==='pm2'&&c[1]==='restart').every(c=>c[2]==='mt5-site-local-review'));
});


test('startup repair refuses unexpected mounts without changing any files',async()=>{
 let writes=0,restarts=0;
 const exec=(cmd,args)=>{if(cmd==='docker'&&args[0]==='inspect')return JSON.stringify([{Mounts:[]}]);restarts++;return '';};
 await assert.rejects(new AsyncFunction('readFile','writeFile','mkdir','copyFile','access','execFileSync','isIP','fetch','console','setTimeout',source)(async()=>'',async()=>{writes++;},async()=>{writes++;},async()=>{writes++;},async()=>{},exec,()=>true,async()=>({}),{log(){},error(){}},fn=>fn()),/Unexpected quote container mounts/);
 assert.equal(writes,0);assert.equal(restarts,0);
});
