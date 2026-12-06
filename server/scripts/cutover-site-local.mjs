import dotenv from 'dotenv';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import WebSocket from 'ws';
import {readFile,writeFile,mkdir,copyFile,realpath,stat,rename,chown,open,unlink} from 'node:fs/promises';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {isIP} from 'node:net';
import {runPrimaryCutover,waitForNginxRoute} from '../services/site-local-cutover-flow.js';
import {databaseFingerprint,assertFingerprints,assertAccount,assertPositions} from '../services/site-local-cutover-check.js';
import {inspectPrimaryConfig,maintenanceConfig,primarySiteConfig} from '../services/site-local-cutover-config.js';

dotenv.config({path:fileURLToPath(new URL('../.env',import.meta.url)),quiet:true});
const [database]=process.argv.slice(2);
if(process.platform!=='linux'||process.getuid()!==0||!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Use root with the approved site-copy database');
if(await realpath(process.cwd())!=='/var/www/terminal')throw Error('Run in /var/www/terminal');
const sourceUrl=new URL(process.env.DATABASE_URL);if(sourceUrl.pathname!=='/terminal')throw Error('First terminal database required');
const targetUrl=new URL(sourceUrl);targetUrl.pathname='/'+database;
const source=new pg.Client({connectionString:sourceUrl.href}),target=new pg.Client({connectionString:targetUrl.href});
const configPath=await realpath('/etc/nginx/sites-enabled/terminal');
if(!['/etc/nginx/sites-available/terminal','/etc/nginx/sites-enabled/terminal'].includes(configPath))throw Error('Unexpected primary configuration path');
const original=await readFile(configPath,'utf8'),metadata=await stat(configPath);inspectPrimaryConfig(original);
if(original.includes('site-local-primary-20261206'))throw Error('Primary site already switched; do not repeat');
const directory='/root/mt5-backups/primary-cutover-'+new Date().toISOString().replace(/[:.]/g,'-');
const lockPath='/root/mt5-account-test/site-local-review/primary-cutover.lock';
const lock=await open(lockPath,'wx',0o600);await lock.writeFile(String(process.pid));await lock.close();
let baseline,saved,token,stopped=false,second,expectedAccount,expectedPositions;
const state={database,startedAt:new Date().toISOString(),stage:'preparing',configPath};
const runSync=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',timeout:15000,maxBuffer:16*1024*1024});
async function run(cmd,args,{stdout='inherit'}={}){
 await new Promise((resolve,reject)=>{
  const child=spawn(cmd,args,{stdio:['ignore',stdout,'inherit']});
  child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error(cmd+' failed (exit '+code+')')));
 });
}
async function journal(stage){state.stage=stage;await writeFile(directory+'/state.json',JSON.stringify(state,null,2),{mode:0o600});}
async function replaceConfig(contents){
 const temp=configPath+'.site-local-next';
 await writeFile(temp,contents,{mode:metadata.mode&0o777});await chown(temp,metadata.uid,metadata.gid);await rename(temp,configPath);
}
async function activate(contents){await replaceConfig(contents);await run('nginx',['-t']);await run('systemctl',['reload','nginx']);}
async function waitRoute(route){
 console.log('Waiting for Nginx route: '+route);
 await waitForNginxRoute(()=>runSync('curl',['--noproxy','*','--silent','--show-error','--max-time','3','--resolve','mt5-alfatrader.ru:443:127.0.0.1','--dump-header','-','--output','/dev/null','--write-out','\nstatus:%{http_code}\n','https://mt5-alfatrader.ru/api/health']),route);
}

async function get(path,port=4005,authorization=token){
 const response=await fetch('http://127.0.0.1:'+port+path,{headers:authorization?{Authorization:'Bearer '+authorization}:{},signal:AbortSignal.timeout(60000)});
 if(!response.ok)throw Error('HTTP '+response.status+' on '+port+path);return response.json();
}
async function assertClosedMarket(){const feed=await get('/api/transfer/feed-status');if(!feed.marketClosed)throw Error('This guarded cutover requires the checked closed-market window');}
async function unchanged(){
 assertFingerprints(baseline,await databaseFingerprint(source));assertFingerprints(baseline,await databaseFingerprint(target));
 for(const table of ['site_local_settlements','site_local_open_requests','site_local_admin_audit']){
  const {rows:[row]}=await target.query('SELECT count(*)::int AS n FROM '+table);if(row.n)throw Error('Local operations appeared: '+table);
 }
 assertAccount(expectedAccount,(await get('/api/account')).account,'New site before release');
 assertPositions(expectedPositions,(await get('/api/positions')).positions,'New site before release');
 await assertClosedMarket();
}
async function dump(name,file){
 const output=await open(directory+'/'+file,'wx',0o600);
 try{await run('docker',['exec','mt5-terminal-db','pg_dump','-U','terminal','-d',name,'-Fc'],{stdout:output.fd});}
 finally{await output.close();}
 if((await stat(directory+'/'+file)).size<100)throw Error('Empty database backup: '+file);
}
function publicGet(path,auth=false,host='mt5-alfatrader.ru'){
 const args=['--noproxy','*','--fail','--silent','--show-error','--max-time','30','--resolve',host+':443:127.0.0.1'];
 if(auth)args.push('-H','Authorization: Bearer '+token);
 args.push('https://'+host+path);return runSync('curl',args);
}
async function socketCheck(){
 await new Promise((resolve,reject)=>{
  const ws=new WebSocket('wss://mt5-alfatrader.ru/ws?token='+encodeURIComponent(token),{lookup:(_host,options,callback)=>options.all?callback(null,[{address:'127.0.0.1',family:4}]):callback(null,'127.0.0.1',4),handshakeTimeout:15000});
  const timer=setTimeout(()=>finish(Error('Public WebSocket response timed out')),20000);let done=false;
  function finish(error){if(done)return;done=true;clearTimeout(timer);ws.terminate();error?reject(error):resolve();}
  ws.on('open',()=>ws.send(JSON.stringify({op:'subscribe',channels:['positions','account']})));
  ws.on('message',raw=>{try{const data=JSON.parse(raw);if(data.channel==='account'){assertAccount(expectedAccount,data.data,'Public WebSocket');finish();}}catch(e){finish(e);}});
  ws.on('error',()=>finish(Error('Public WebSocket unavailable')));ws.on('close',()=>finish(Error('Public WebSocket closed before account response')));
 });
}
try{
 await source.connect();await target.connect();
 await runPrimaryCutover({
  async preflight(){
   await run('node',['server/scripts/check-site-local-cutover.mjs',database]);
   const list=JSON.parse(runSync('pm2',['jlist']));second=list.find(p=>p.name==='mt5-terminal-api-2');
   if(!second||second.pm2_env.status!=='online')throw Error('Second site must remain online');
   baseline=await databaseFingerprint(source);assertFingerprints(baseline,await databaseFingerprint(target));
   ({rows:[saved]}=await target.query('SELECT * FROM transfer_snapshots ORDER BY id DESC LIMIT 1'));
   const {rows:[user]}=await target.query("SELECT id,login,role FROM users WHERE active=true AND role='admin' ORDER BY id LIMIT 1");
   const key=await readFile('/root/mt5-account-test/site-local-review/session-signing.key','utf8');
   token=jwt.sign({sub:String(user.id),login:user.login,role:user.role},key,{expiresIn:'15m'});
   expectedAccount=(await get('/api/account')).account;expectedPositions=(await get('/api/positions')).positions;
   const ip=runSync('docker',['inspect','-f','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}','mt5-account-test-display']).trim();
   if(!isIP(ip))throw Error('New quote-provider address unavailable');
   const response=await fetch('http://'+ip+':8890/v1/account',{signal:AbortSignal.timeout(15000)});const provider=await response.json();
   if(!response.ok||String(provider.login)!=='2000138707')throw Error('Wrong quote provider account');
   await assertClosedMarket();
   if(await readFile(configPath,'utf8')!==original)throw Error('Nginx configuration changed during preflight');
   await mkdir(directory,{mode:0o700});
   await writeFile(directory+'/nginx-terminal.conf',original,{mode:0o600});
   await copyFile('/root/.pm2/dump.pm2',directory+'/pm2-dump-before.json');
   state.before={positions:expectedPositions.length,account:expectedAccount,tables:baseline,secondPid:second.pid};
   await journal('preflight-ok');console.log('BACKUP='+directory);
  },
  async maintenance(){await journal('maintenance');await activate(maintenanceConfig(original));await waitRoute('maintenance');},
  async freezeAndBackup(){
   await run('node',['server/scripts/check-site-local-cutover.mjs',database]);
   stopped=true;await run('pm2',['stop','mt5-terminal-api']);
   await unchanged();
   await dump('terminal','source-terminal.dump');await dump(database,'new-site.dump');
   await unchanged();await journal('databases-backed-up-source-stopped');
  },
  async readOnly(){await activate(primarySiteConfig(original,{readOnly:true}));await waitRoute('readonly');await journal('new-site-read-only');},
  async verify(){
   const health=JSON.parse(publicGet('/api/health'));if(!health.source?.siteLocal)throw Error('Primary domain returned wrong application');
   assertAccount(expectedAccount,JSON.parse(publicGet('/api/account',true)).account,'Primary HTTPS');
   assertPositions(expectedPositions,JSON.parse(publicGet('/api/positions',true)).positions,'Primary HTTPS');
   if(!JSON.parse(publicGet('/api/health',false,'www.mt5-alfatrader.ru')).source?.siteLocal)throw Error('WWW endpoint mismatch');
   for(const path of ['/mobile/login','/pc/']){
    const html=publicGet(path);if(!html.includes('</html>')||html.includes('transfer-preview-status'))throw Error('Unexpected public HTML: '+path);
    const assets=[...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/g)].map(m=>new URL(m[1],'https://mt5-alfatrader.ru'+path));
    if(!assets.length)throw Error('Missing public assets: '+path);
    for(const asset of assets)if(asset.hostname==='mt5-alfatrader.ru'){
     const body=publicGet(asset.pathname+asset.search);if(!body.trim()||/^\s*<!doctype html/i.test(body))throw Error('Missing public script/style: '+asset.pathname);
    }
   }
   await socketCheck();await unchanged();
   const current=JSON.parse(runSync('pm2',['jlist'])).find(p=>p.name==='mt5-terminal-api-2');
   if(current?.pid!==second.pid||current.pm2_env.status!=='online')throw Error('Second site process changed');
   await journal('public-checks-ok');
  },
  async saveStartup(){await run('pm2',['save']);await journal('startup-saved');},
  async release(markReleased){
   await unchanged();await replaceConfig(primarySiteConfig(original));await run('nginx',['-t']);
   await journal('releasing-public-writes');markReleased();
   await run('systemctl',['reload','nginx']);await waitRoute('open');
  },
  async complete(){
   await journal('complete');
   console.log('PRIMARY_SITE_SWITCHED РІР‚вЂќ mt5-alfatrader.ru now uses the independent site ledger');
   console.log('Positions='+expectedPositions.length+' Balance='+expectedAccount.balance);
   console.log('Old API stopped; second site unchanged; old broker account was not closed.');
   console.log('After public use, do not restore the old database without reconciling new operations.');
  },
  async rollback(){
   console.error('Restoring previous primary service and Nginx configurationРІР‚В¦');
   // Restore traffic only after the previous API is available again.
   if(stopped){await run('pm2',['restart','mt5-terminal-api']);
    let ready=false;for(let i=0;i<30;i++){try{const health=await get('/api/health',4000,null);if(health.status==='ok'){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}if(!ready)throw Error('Previous API unavailable');}
   await activate(original);await waitRoute('original');await run('pm2',['save']);await journal('rolled-back');
   console.log('PRIMARY_CUTOVER_ROLLED_BACK РІР‚вЂќ old primary site restored');
  }
 });
}catch(error){
 console.error((error.publicWritesMayBeEnabled?'PRIMARY_CUTOVER_REVIEW_REQUIRED: ':'PRIMARY_CUTOVER_STOPPED: ')+error.message);
 if(error instanceof AggregateError)for(const e of error.errors)console.error(e.message);
 if(error.publicWritesMayBeEnabled)console.error('Public writes may be enabled. Do not automatically revert the old database.');
 process.exitCode=1;
}finally{await Promise.allSettled([source.end(),target.end()]);await unlink(lockPath);}
