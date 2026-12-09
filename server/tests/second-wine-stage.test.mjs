import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {inspectSecondWineStage,secondWineLaunchScript,prepareSecondStartup} from '../services/second-wine-stage.js';
const source=(await readFile(new URL('../scripts/stage-second-wine11.mjs',import.meta.url),'utf8')).replace(/^import .*;$/gm,'');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const profile='/var/lib/docker/volumes/mt5-terminal-2_mt5_wine2/_data';
const old={Name:'/mt5-terminal-mt52',Mounts:[{Type:'volume',Source:profile,Destination:'/root/.mt5'},{Type:'bind',Source:'/var/www/terminal2/mt5/container/data',Destination:'/opt/data'}],Config:{Env:['VNC_PASSWORD=test-secret','MT5_LOGIN=2000138708','MT5_INVESTOR_PASSWORD=second-private-test','MT5_SERVER=AlfaForexRU-Real']}};
const working={Name:'/mt5-account-test-display',Image:'sha256:'+'a'.repeat(64)};
function fixture(failStart=false){
 const calls=[],writes=new Map();let startFailed=false;
 const exec=(cmd,args)=>{
  calls.push([cmd,...args]);
  if(cmd==='docker'&&args[0]==='inspect')return JSON.stringify([args[1]==='mt5-terminal-mt52'?old:args[1]==='mt5-account-test-display'?working:{NetworkSettings:{Networks:{bridge:{IPAddress:'172.17.0.12'}}}}]);
  if(cmd==='docker'&&args[0]==='run')return 'wine-11.0';
  if(cmd==='docker'&&args[0]==='ps')return 'mt5-terminal-mt52\nmt5-account-test-display';
  if(cmd==='du')return '1000 '+profile;
  return '';
 };
 const spawn=(cmd,args)=>{
  calls.push([cmd,...args]);
  const fail=failStart&&!startFailed&&cmd==='docker'&&args[0]==='start'&&args[1]==='mt5-second-wine11-review';
  if(fail)startFailed=true;
  const result={once(name,fn){if(name==='exit')queueMicrotask(()=>fn(fail?1:0));return result;}};return result;
 };
 const read=async path=>Buffer.from(path.endsWith('startup.ini')?'[Common]\nLogin=2000108452\nPassword=old-private-test\n[Experts]\nAllowLiveTrading=0\n':'DATABASE_URL=postgres://127.0.0.1:5433/terminal');
 const net=()=>{const s={once(){return s;},listen(port,host,fn){assert.equal(port,6083);assert.equal(host,'127.0.0.1');fn();},close(fn){fn();}};return s;};
 const pg={Client:class{async connect(){}async query(sql,params){assert.match(sql,/^SELECT account_number/);assert.deepEqual(params,['2000138708']);return {rows:[{account_number:'2000138708'}]};}async end(){}}};
 const params=[read,async(path,data)=>writes.set(path,data),async()=>{},async()=>{},async()=>({bavail:10*1024**3,bsize:1}),exec,spawn,()=>true,net,{parse:()=>({DATABASE_URL:'postgres://127.0.0.1:5433/terminal'})},pg,inspectSecondWineStage,secondWineLaunchScript,prepareSecondStartup,async path=>{assert.ok(path.startsWith('/root/mt5-second-wine11/stage-'));}, {platform:'linux',getuid:()=>0},async()=>({ok:true,json:async()=>({login:2000138708})}),{log(){}},fn=>fn()];
 const execute=()=>new AsyncFunction('readFile','writeFile','mkdir','access','statfs','execFileSync','spawn','isIP','createServer','dotenv','pg','inspectSecondWineStage','secondWineLaunchScript','prepareSecondStartup','unlink','process','fetch','console','setTimeout',source)(...params);
 return {calls,writes,execute};
}
test('second terminal staging copies its profile and does not restart primary services or change the site database',async()=>{
 const f=fixture();await f.execute();
 assert.ok(f.calls.some(c=>c[0]==='docker'&&c[1]==='stop'&&c[2]==='mt5-terminal-mt52'));
 assert.ok(f.calls.some(c=>c[0]==='cp'&&c[1]==='-a'&&c[3]===profile+'/.'));
 const create=f.calls.find(c=>c[0]==='docker'&&c[1]==='create');assert.ok(create.includes('127.0.0.1:6083:6080'));
 assert.ok(!create.some(a=>a.includes('src='+profile)));
 assert.ok(!f.calls.some(c=>c[0]==='pm2'));
 assert.ok(!f.calls.some(c=>c[0]==='docker'&&['stop','start','restart'].includes(c[1])&&c[2]==='mt5-account-test-display'));
 assert.ok([...f.writes.entries()].some(([p,data])=>p.endsWith('stage.json')&&JSON.parse(data).phase==='bridge-verified'));
 const stagedIni=[...f.writes.entries()].find(([p])=>p.endsWith('/startup.ini'));assert.ok(stagedIni[0].startsWith('/root/mt5-second-wine11/stage-'));assert.match(stagedIni[1].toString(),/Login=2000138708/);assert.doesNotMatch(stagedIni[1].toString(),/old-private-test/);
 const script=secondWineLaunchScript();assert.match(script,/\$\{WINEDLLOVERRIDES/);assert.ok(!script.includes('\\${'));
 assert.match(script,/startup\.ini/);assert.doesNotMatch(script,/AllowLiveTrading=|Login=|Password=/);
});
test('stage refuses primary profiles and restores only the old second container if creation fails',async()=>{
 assert.throws(()=>inspectSecondWineStage({...old,Name:'/mt5-terminal-mt5'},working),/Only the second/);
 const f=fixture(true);await assert.rejects(f.execute(),/docker failed/);
 assert.ok(f.calls.some(c=>c[0]==='docker'&&c[1]==='start'&&c[2]==='mt5-terminal-mt52'));
 assert.ok(!f.calls.some(c=>c[0]==='docker'&&c[1]==='restart'));
});

test('second startup replaces stale first-account credentials only in the copy and preserves expert permissions',()=>{
 const original=Buffer.from('[Common]\r\nLogin=2000108452\r\nPassword=old-password\r\nServer=OldServer\r\n[Experts]\r\nAllowLiveTrading=0\r\n');
 const result=prepareSecondStartup(original,old.Config.Env);const changed=result.content.toString();
 assert.equal(result.login,'2000138708');assert.match(changed,/Password=second-private-test/);assert.doesNotMatch(changed,/old-password/);assert.match(changed,/AllowLiveTrading=0/);
 assert.match(original.toString(),/Login=2000108452/);
 const unicode=Buffer.concat([Buffer.from([255,254]),Buffer.from(original.toString(),'utf16le')]);const utf=prepareSecondStartup(unicode,old.Config.Env);assert.equal(utf.content[0],255);assert.match(utf.content.subarray(2).toString('utf16le'),/Login=2000138708/);
 assert.throws(()=>prepareSecondStartup(original,['MT5_LOGIN=2000138708']),/password is not configured/);
 assert.throws(()=>prepareSecondStartup(original,['MT5_LOGIN=2000108452','MT5_PASSWORD=x']),/must configure/);
});
