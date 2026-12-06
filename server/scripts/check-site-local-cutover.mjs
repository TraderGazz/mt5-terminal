import dotenv from 'dotenv';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import {readFile,realpath} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {databaseFingerprint,assertFingerprints,assertAccount,assertPositions} from '../services/site-local-cutover-check.js';
import {inspectPrimaryConfig} from '../services/site-local-cutover-config.js';

dotenv.config({path:fileURLToPath(new URL('../.env',import.meta.url)),quiet:true});
const [database]=process.argv.slice(2);
if(process.platform!=='linux'||process.getuid()!==0||!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Use root on the first terminal server with the site copy database name');
if(await realpath(process.cwd())!=='/var/www/terminal')throw Error('Run in /var/www/terminal');
const sourceUrl=new URL(process.env.DATABASE_URL);if(sourceUrl.pathname!=='/terminal')throw Error('First terminal source required');
const targetUrl=new URL(sourceUrl);targetUrl.pathname='/'+database;
const source=new pg.Client({connectionString:sourceUrl.href}),target=new pg.Client({connectionString:targetUrl.href});
const run=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',timeout:15000});
async function get(path,port,token){
 const response=await fetch('http://127.0.0.1:'+port+path,{headers:token?{Authorization:'Bearer '+token}:{},signal:AbortSignal.timeout(60000)});
 if(!response.ok)throw Error('HTTP '+response.status+' on '+port+path);
 return response.json();
}
try{
 inspectPrimaryConfig(await readFile('/etc/nginx/sites-enabled/terminal','utf8'));
 run('nginx',['-t']);
 // Check both SNI names before stopping the source or changing public traffic.
 // HTTP 503 is acceptable during the second preflight's maintenance stage;
 // certificate verification remains mandatory (no --insecure).
 for(const host of ['mt5-alfatrader.ru','www.mt5-alfatrader.ru']){
  try{run('curl',['--noproxy','*','--silent','--show-error','--max-time','10','--resolve',host+':443:127.0.0.1','--output','/dev/null','https://'+host+'/api/health']);}
  catch{throw Error('HTTPS certificate/connection check failed before cutover: '+host);}
 }

 const processes=JSON.parse(run('pm2',['jlist']));
 for(const [name,script] of [['mt5-terminal-api','/var/www/terminal/server/index.js'],['mt5-site-local-review','/var/www/terminal/server/site-local-review.mjs']]){
  const rows=processes.filter(p=>p.name===name);
  if(rows.length!==1||rows[0].pm2_env.status!=='online')throw Error('Expected one online process: '+name);
  // The old entrypoint may be index.mjs; validate its project boundary rather than a guessed suffix.
  const entry=rows[0].pm2_env.pm_exec_path;
  if(name==='mt5-terminal-api'?!entry?.startsWith('/var/www/terminal/server/'):entry!==script)throw Error('Unexpected PM2 entrypoint: '+name);
  if(name==='mt5-site-local-review'&&(rows[0].pm2_env.SITE_LOCAL_DATABASE!==database||rows[0].pm2_env.SITE_LOCAL_TOKEN_FILE!=='/root/mt5-account-test/site-local-review/session-signing.key'))throw Error('Restart new service with the updated startup script first');
 }
 await source.connect();await target.connect();
 for(const c of [source,target])await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 const sourceHash=await databaseFingerprint(source),targetHash=await databaseFingerprint(target);
 assertFingerprints(sourceHash,targetHash);
 const {rows:[saved]}=await target.query('SELECT * FROM transfer_snapshots ORDER BY id DESC LIMIT 1');
 if(!saved||String(saved.source_login)!=='2000108452')throw Error('Wrong source snapshot');
 for(const table of ['site_local_settlements','site_local_open_requests','site_local_admin_audit']){
  const {rows:[row]}=await target.query('SELECT count(*)::int AS n FROM '+table);
  if(row.n)throw Error('Copy already contains local operations: '+table+'; review before switching');
 }
 const {rows:[user]}=await source.query("SELECT id,login,role FROM users WHERE active=true AND role='admin' ORDER BY id LIMIT 1");
 if(!user||!process.env.JWT_SECRET)throw Error('Active source administrator and signing configuration required');
 const payload={sub:String(user.id),login:user.login,role:user.role};
 const oldToken=jwt.sign(payload,process.env.JWT_SECRET,{expiresIn:'5m'});
 const key=await readFile('/root/mt5-account-test/site-local-review/session-signing.key','utf8');
 if(!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid local signing file');
 const newToken=jwt.sign(payload,key,{expiresIn:'5m'});
 const oldAccount=(await get('/api/account',4000,oldToken)).account;
 const newAccount=(await get('/api/account',4005,newToken)).account;
 assertAccount(saved.account_view,oldAccount,'Source since capture');assertAccount(oldAccount,newAccount,'New site');
 const oldPositions=(await get('/api/positions',4000,oldToken)).positions;
 const newPositions=(await get('/api/positions',4005,newToken)).positions;
 assertPositions(saved.payload.sitePositions.positions,oldPositions,'Source since capture');assertPositions(oldPositions,newPositions,'New site');
 const health=await get('/api/health',4005);if(!health.source?.siteLocal)throw Error('Wrong new application');
 const feed=await get('/api/transfer/feed-status',4005);
 if(!feed.live&&!feed.marketClosed)throw Error('Quote feed unavailable');
 const quotes=await get('/api/quote-list',4005,newToken);
 if(!Array.isArray(quotes.quotes)||quotes.quotes.length<4)throw Error('Incomplete displayed quotes');
 for(const path of ['/mobile/login','/pc/']){
  const response=await fetch('http://127.0.0.1:4005'+path,{signal:AbortSignal.timeout(15000)});
  const html=await response.text();if(!response.ok||!html.includes('</html>')||html.includes('transfer-preview-status'))throw Error('Unexpected new HTML: '+path);
 }
 for(const c of [source,target])await c.query('COMMIT');
 console.log(JSON.stringify({database,capturedAt:saved.captured_at,positions:newPositions.length,balance:newAccount.balance,tables:Object.fromEntries(Object.entries(sourceHash).map(([t,v])=>[t,v.rows])),feed},null,2));
 console.log('CUTOVER_PREFLIGHT_OK вЂ” nginx, domains, services and financial data were not changed');
}catch(error){console.error('CUTOVER_PREFLIGHT_STOPPED: '+error.message);process.exitCode=1;}
finally{await Promise.allSettled([source.end(),target.end()]);}
