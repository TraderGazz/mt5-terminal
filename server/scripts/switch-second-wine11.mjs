import dotenv from 'dotenv';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import {readFile,writeFile,mkdir,copyFile,open,stat,realpath,unlink} from 'node:fs/promises';
import {spawn,execFileSync} from 'node:child_process';
import {createServer,isIP} from 'node:net';
import {toIso} from '../services/mt5-bridge/normalize.js';
import {secondBridgeEnvironment,secondProductionArguments,switchSecondWine} from '../services/second-wine-cutover.js';
if(process.platform!=='linux'||process.getuid()!==0)throw Error('Use root on the terminal server');
const stageDir=await realpath(process.argv[2]||'');
if(!stageDir.startsWith('/root/mt5-second-wine11/stage-'))throw Error('Expected the verified stage directory');
const stage=JSON.parse(await readFile(stageDir+'/stage.json','utf8'));if(stage.directory!==stageDir)throw Error('Stage directory mismatch');
const envFile='/var/www/terminal2/server/.env';const original=await readFile(envFile,'utf8');const config=dotenv.parse(original);
const dbUrl=new URL(config.DATABASE_URL);if(dbUrl.hostname!=='127.0.0.1'||dbUrl.port!=='5433'||dbUrl.pathname!=='/terminal')throw Error('Expected the second database on localhost:5433/terminal');
const production='mt5-terminal-mt52-wine11',reviewName='mt5-second-wine11-review';
const capture=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',timeout:15000,maxBuffer:8*1024*1024});
async function run(command,args,{stdout='inherit',env=process.env}={}){await new Promise((resolve,reject)=>{const p=spawn(command,args,{env,stdio:['ignore',stdout,'inherit']});p.once('error',reject);p.once('exit',code=>code===0?resolve():reject(Error(command+' failed '+code)));});}
const inspect=name=>JSON.parse(capture('docker',['inspect',name]))[0];
const pmList=()=>JSON.parse(capture('pm2',['jlist']));
const newHttp='http://127.0.0.1:18892/v1',newWs='ws://127.0.0.1:18892';
const updated=secondBridgeEnvironment(original);
const backup='/root/mt5-backups/second-wine11-switch-'+new Date().toISOString().replace(/[:.]/g,'-');
const db=new pg.Client({connectionString:dbUrl.href,connectionTimeoutMillis:5000});
let review,createArgs,primaryPid,secondProcess,user,expectedDisplay,created=false,reviewChanged=false,envChanged=false;
const metadata={stage:stageDir,expectedLogin:'2000138708',production,phase:'preparing'};
const save=phase=>{metadata.phase=phase;return writeFile(backup+'/state.json',JSON.stringify(metadata,null,2),{mode:0o600});};
async function get(url,token){
 const response=await fetch(url,{headers:token?{Authorization:'Bearer '+token}:{},signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw Error('HTTP '+response.status+' while checking second site');return response.json();
}
async function bridge(base){
 const account=await get(base+'/account');if(String(account.login)!=='2000138708'||account.server!=='AlfaForexRU-Real')throw Error('Second account identity mismatch');
 const quote=await get(base+'/quote?symbol=EURUSDrfd');const time=Date.parse(toIso(quote.time));const age=Date.now()-time;
 if(quote.symbol!=='EURUSDrfd'||!(quote.bid>0)||!(quote.ask>=quote.bid)||!Number.isFinite(age)||age < -10000||age>120000)throw Error('Fresh second-account quotes unavailable');
 return {account,quote};
}
async function waitBridge(){
 for(let i=0;i<60;i++){try{return await bridge(newHttp);}catch(error){if(i===59)throw error;}if(i%10===0)console.log('Waiting for production second terminal...');await new Promise(r=>setTimeout(r,1500));}
}
async function checkMain(){
 const info=pmList().find(p=>p.name==='mt5-site-local-review');if(info?.pid!==primaryPid||info.pm2_env.status!=='online')throw Error('Primary process changed; inspect it independently');
 if(!(await get('http://127.0.0.1:4005/api/health')).source?.siteLocal)throw Error('Primary health unavailable');
}
const lockPath='/root/mt5-second-wine11/cutover.lock';
const lock=await open(lockPath,'wx',0o600);await lock.writeFile(String(process.pid));await lock.close();
try{
 await db.connect();
 await switchSecondWine({
  async preflight(){
   review=inspect(reviewName);createArgs=secondProductionArguments(stage,review);
   if(review.State.Status!=='running')throw Error('Verified stage must be running');
   if(inspect('mt5-terminal-mt52').State.Running)throw Error('Old second container must remain stopped');
   if(capture('docker',['ps','-a','--format','{{.Names}}']).split(/\r?\n/).includes(production))throw Error('Production replacement already exists; inspect before retrying');
   const ip=review.NetworkSettings.Networks.bridge?.IPAddress;if(!isIP(ip))throw Error('Stage IP unavailable');await bridge('http://'+ip+':8890/v1');
   for(const port of [6081,18892])await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(port,'127.0.0.1',()=>s.close(resolve));});
   const list=pmList();const primary=list.find(p=>p.name==='mt5-site-local-review');secondProcess=list.find(p=>p.name==='mt5-terminal-api-2');
   if(!primary||primary.pm2_env.status!=='online'||secondProcess?.pm2_env.status!=='online'||!secondProcess.pm2_env.pm_exec_path?.startsWith('/var/www/terminal2/server/'))throw Error('Expected primary and second services');
   primaryPid=primary.pid;await checkMain();
   const {rows:[account]}=await db.query('SELECT display_login FROM accounts WHERE account_number=$1',['2000138708']);if(!account)throw Error('Second account branding row absent');expectedDisplay=account.display_login||'2000138708';
   ({rows:[user]}=await db.query("SELECT id,login,role FROM users WHERE active=true AND role='admin' ORDER BY id LIMIT 1"));if(!user||!config.JWT_SECRET)throw Error('Existing second-site administrator required for verification');
   const {rows:[role]}=await db.query('SELECT current_user AS username');
   await mkdir(backup,{mode:0o700});await writeFile(backup+'/server.env',original,{mode:0o600});await writeFile(backup+'/review.json',JSON.stringify(review,null,2),{mode:0o600});await copyFile('/root/.pm2/dump.pm2',backup+'/pm2-before.json');
   const dump=await open(backup+'/second-site.dump','wx',0o600);
   try{await run('docker',['exec','mt5-terminal-db2','pg_dump','-U',role.username,'-d','terminal','-Fc'],{stdout:dump.fd});}finally{await dump.close();}
   if((await stat(backup+'/second-site.dump')).size<100)throw Error('Empty second database backup');
   console.log('BACKUP='+backup);await save('preflight-ok');
  },
  async production(){
   reviewChanged=true;await run('docker',['update','--restart=no',reviewName]);await run('docker',['stop',reviewName]);
   await run('docker',createArgs);created=true;await run('docker',['start',production]);await waitBridge();
   console.log('Checking restart of the new second terminal...');await run('docker',['restart',production]);await waitBridge();await save('production-bridge-verified');
  },
  async switchService(){
   if(await readFile(envFile,'utf8')!==original)throw Error('Second .env changed during preparation');
   envChanged=true;await writeFile(envFile,updated);
   await run('pm2',['restart','mt5-terminal-api-2','--update-env'],{env:{...process.env,MT5_BRIDGE_URL:newHttp,MT5_BRIDGE_WS:newWs}});await save('service-switched');
  },
  async verifySite(){
   let healthy=false;
   for(let i=0;i<40;i++){try{const h=await get('http://127.0.0.1:4001/api/health');if(h.db?.ready&&h.mt5?.connected){healthy=true;break;}}catch{}await new Promise(r=>setTimeout(r,1500));}
   if(!healthy)throw Error('Second API did not reconnect to MT5');
   const token=jwt.sign({sub:String(user.id),login:user.login,role:user.role},config.JWT_SECRET,{expiresIn:'5m'});
   const data=await get('http://127.0.0.1:4001/api/account',token);if(String(data.account?.login)!==String(expectedDisplay)||!Number.isFinite(data.account?.balance))throw Error('Second site account display mismatch');
   const publicHealth=JSON.parse(capture('curl',['--noproxy','*','--fail','--silent','--show-error','--max-time','10','--resolve','mt-trader.ru:443:127.0.0.1','https://mt-trader.ru/api/health']));if(!publicHealth.db?.ready||!publicHealth.mt5?.connected)throw Error('Public second site is not connected');
   await checkMain();await save('public-verified');
  },
  async persist(){
   await run('pm2',['save']);await save('complete');
   console.log('SECOND_SITE_RESTORED - mt-trader.ru uses Wine 11, broker 2000138708, display '+expectedDisplay);
   console.log('Bridge: localhost:18892; desktop: localhost:6081. Restart of the replacement terminal verified.');
   console.log('Original second profile and database backup retained; primary services were not restarted.');
  },
  async rollback(){
   if(created)await run('docker',['stop',production]);
   if(reviewChanged){await run('docker',['update','--restart='+review.HostConfig.RestartPolicy.Name,reviewName]);await run('docker',['start',reviewName]);}
   if(envChanged){await writeFile(envFile,original);await run('pm2',['restart','mt5-terminal-api-2','--update-env'],{env:{...process.env,MT5_BRIDGE_URL:secondProcess.pm2_env.MT5_BRIDGE_URL||config.MT5_BRIDGE_URL,MT5_BRIDGE_WS:secondProcess.pm2_env.MT5_BRIDGE_WS||config.MT5_BRIDGE_WS||'ws://mt5:8890'}});await run('pm2',['save']);}
   await save('rolled-back');console.log('SECOND_SWITCH_ROLLED_BACK - review restored, database was not rolled back');
  }
 });
}catch(error){console.error((error.siteAlreadyVerified?'SECOND_SWITCH_SAVE_REQUIRED: ':'SECOND_SWITCH_STOPPED: ')+error.message);if(error instanceof AggregateError)for(const e of error.errors)console.error(e.message);process.exitCode=1;}
finally{await db.end();await unlink(lockPath);}
