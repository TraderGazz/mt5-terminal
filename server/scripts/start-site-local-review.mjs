import dotenv from 'dotenv';
import pg from 'pg';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile,stat} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {allocateCapturedMargin} from '../services/site-margin-allocation.js';
import {initializeSiteLocalLedger} from '../services/site-local-ledger.js';
import {createSiteLocalReview} from '../services/site-local-review.js';
dotenv.config({path:fileURLToPath(new URL('../.env',import.meta.url)),quiet:true});
const [database,baseUrl]=process.argv.slice(2);
if(!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Use fresh site-only capture database');
const source=new URL(process.env.DATABASE_URL);if(source.pathname!=='/terminal')throw Error('First terminal configuration required');
const url=new URL(source);url.pathname='/'+database;
const pool=new pg.Pool({connectionString:url.href,max:3});let saved,positions;
try{
 await pool.query(await readFile(new URL('../../database/migrations/019_site_local_ledger.sql',import.meta.url),'utf8'));
 await pool.query(await readFile(new URL('../../database/migrations/020_site_local_admin.sql',import.meta.url),'utf8'));
 ({rows:[saved]}=await pool.query('SELECT * FROM transfer_snapshots ORDER BY id DESC LIMIT 1'));
 if(!saved)throw Error('Snapshot absent');
 ({rows:positions}=await pool.query('SELECT * FROM transferred_positions WHERE snapshot_id=$1 ORDER BY original_ticket',[saved.id]));
 const original=new Set(saved.payload.sitePositions.positions.map(p=>String(p.id)));
 if([...original].some(id=>!positions.some(p=>String(p.original_ticket)===id)))throw Error('Incomplete snapshot');
 const {rows:session}=await pool.query('SELECT snapshot_id FROM site_local_sessions WHERE snapshot_id=$1',[saved.id]);
 if(!session.length){const client=await pool.connect();try{await client.query('BEGIN');await initializeSiteLocalLedger(client,saved.id,allocateCapturedMargin(saved,positions));await client.query('COMMIT');}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
 await createSiteLocalReview({pool,saved,positions,baseUrl}).readState();
}finally{await pool.end();}
async function run(cmd,args,env=process.env){await new Promise((resolve,reject)=>{const child=spawn(cmd,args,{stdio:'inherit',env});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error(cmd+' failed '+code)));});}
const root='/root/mt5-account-test/site-local-review';const client=root+'/preview-client',desktop=root+'/preview-desktop';
await mkdir(client,{recursive:true,mode:0o700});await mkdir(desktop,{recursive:true,mode:0o700});
const tokenFile=root+'/session-signing.key';
try{await writeFile(tokenFile,randomBytes(32).toString('hex'),{mode:0o600,flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
if(!/^[a-f0-9]{64}$/.test(await readFile(tokenFile,'utf8'))||((await stat(tokenFile)).mode&0o077))throw Error('Invalid or non-private session signing file');

await run('npm',['--workspace','client','run','build','--','--outDir',client,'--emptyOutDir'],{...process.env,VITE_DATA_SOURCE:'api',VITE_SITE_LOCAL_QUOTES:'true',VITE_API_URL:'/api',VITE_WS_URL:'',VITE_SYMBOL:'EURUSDrfd',VITE_VIEWER_CAN_CLOSE:'false',VITE_DEPOSIT_LEDGER_ENABLED:'true'});
await run('npm',['--workspace','desktop','run','build','--','--outDir',desktop,'--emptyOutDir']);
const env={...process.env,SITE_LOCAL_DATABASE:database,SITE_LOCAL_TOKEN_FILE:tokenFile,SITE_LOCAL_QUOTE_URL:baseUrl,SITE_LOCAL_QUOTE_CONTAINER:'mt5-account-test-display',SITE_LOCAL_CLIENT_DIR:client,SITE_LOCAL_DESKTOP_DIR:desktop};
const exists=await new Promise(resolve=>{const p=spawn('pm2',['describe','mt5-site-local-review'],{stdio:'ignore'});p.once('error',()=>resolve(false));p.once('exit',code=>resolve(code===0));});
if(exists)await run('pm2',['restart','mt5-site-local-review','--update-env','--restart-delay','5000','--max-restarts','100'],env);
else await run('pm2',['start',fileURLToPath(new URL('../site-local-review.mjs',import.meta.url)),'--name','mt5-site-local-review','--restart-delay','5000','--max-restarts','100'],env);
let ready=false;
for(let i=0;i<30;i++){try{const r=await fetch('http://127.0.0.1:4005/api/health',{signal:AbortSignal.timeout(1000)});const d=await r.json();if(d.source?.siteLocal){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
if(!ready)throw Error('Inspect pm2 logs mt5-site-local-review');
const feed=await fetch('http://127.0.0.1:4005/api/transfer/feed-status',{signal:AbortSignal.timeout(60000)});if(!feed.ok)throw Error('Site quote feed unavailable');
console.log(JSON.stringify({database,positions:positions.filter(p=>p.status==='open').length,capturedBalance:saved.account_view.balance,marginPolicy:'captured proportional lot allocation; new positions use captured leverage',brokerTradingRequests:0,scope:'Separate localhost service; domains and production unchanged'},null,2));
console.log('SITE_LOCAL_REVIEW_READY — http://127.0.0.1:4005/mobile/login');
