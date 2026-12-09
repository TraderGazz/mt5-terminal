import {waitForSiteDatabase,probeSiteDatabases} from './services/site-startup-recovery.js';
import {createSiteLocalBranding} from './services/site-local-branding.js';
import {readFile,stat} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {isIP} from 'node:net';
import {createSiteLocalAdmin} from './services/site-local-admin.js';
import dotenv from 'dotenv';
import pg from 'pg';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve,basename} from 'node:path';
import {createTransferPreviewApp} from './services/transfer-preview-app.js';
import {createSiteLocalReview} from './services/site-local-review.js';
import {attachTransferPreviewFeed} from './services/transfer-live-preview.js';
dotenv.config({path:fileURLToPath(new URL('./.env',import.meta.url)),quiet:true});
const database=process.env.SITE_LOCAL_DATABASE;
if(!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Dedicated site-test database required');
const url=new URL(process.env.DATABASE_URL);url.pathname='/'+database;process.env.DATABASE_URL=url.href;
process.env.MT5_BRIDGE='real';process.env.MT5_BRIDGE_URL='http://127.0.0.1:9/v1';process.env.MT5_BRIDGE_WS='ws://127.0.0.1:9';
if(process.env.SITE_LOCAL_TOKEN_FILE){
 if(process.env.SITE_LOCAL_TOKEN_FILE!=='/root/mt5-account-test/site-local-review/session-signing.key')throw Error('Unexpected token file');
 const key=await readFile(process.env.SITE_LOCAL_TOKEN_FILE,'utf8');
 if(!/^[a-f0-9]{64}$/.test(key)||((await stat(process.env.SITE_LOCAL_TOKEN_FILE)).mode&0o077))throw Error('Invalid token file');
 process.env.JWT_SECRET=key;
}else process.env.JWT_SECRET=randomBytes(32).toString('hex');
const clientDir=resolve(process.env.SITE_LOCAL_CLIENT_DIR||'');
const desktopDir=resolve(process.env.SITE_LOCAL_DESKTOP_DIR||'');
if(basename(clientDir)!=='preview-client'||basename(desktopDir)!=='preview-desktop')throw Error('Separate client builds required');
const pool=new pg.Pool({connectionString:url.href,max:5,connectionTimeoutMillis:5000});
let databasesReady=false;
pool.on('error',error=>{
 databasesReady=false;
 console.error('[site-local] Database connection interrupted:',error.code||error.message);
});
const {saved,positions}=await waitForSiteDatabase(async()=>{
 const {rows:[saved]}=await pool.query({text:'SELECT * FROM transfer_snapshots ORDER BY id DESC LIMIT 1',query_timeout:10000});
 if(!saved)throw Error('Snapshot absent');
 const {rows:positions}=await pool.query({text:'SELECT * FROM transferred_positions WHERE snapshot_id=$1 ORDER BY original_ticket',values:[saved.id],query_timeout:10000});
 return {saved,positions};
});
const {initDb,isDbReady}=await import('./db.js');const {default:authRouter,authRequired,requireRole}=await import('./routes/auth.js');const {default:historyRouter}=await import('./routes/history.js');
initDb();
const {query}=await import('./db.js');
await waitForSiteDatabase(()=>query({text:'SELECT 1',query_timeout:5000}));
databasesReady=true;
let quoteUrl=process.env.SITE_LOCAL_QUOTE_URL;
if(process.env.SITE_LOCAL_QUOTE_CONTAINER==='mt5-account-test-display'){
 const ip=execFileSync('docker',['inspect','-f','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}','mt5-account-test-display'],{encoding:'utf8',timeout:10000}).trim();
 if(!isIP(ip))throw Error('Quote container has no valid IP yet');
 quoteUrl='http://'+ip+':8890/v1';
}
const ledger=createSiteLocalReview({pool,saved,positions,baseUrl:quoteUrl,displayLogin:String(saved.target_login)});
const branding=createSiteLocalBranding({query,saved,displayLogin:String(saved.target_login)});
const localTrading={...ledger,readBranding:branding.read,writeBranding:branding.write,readState:async()=>{const state=await ledger.readState();return {...state,account:branding.apply(state.account,await branding.read())};}};
const {default:legacyAdmin}=await import('./routes/admin.js');
const {default:tradesRouter}=await import('./routes/trades.js');
const {default:mailRouter}=await import('./routes/mail.js');
const siteAdminRouter=createSiteLocalAdmin({database,saved,readState:localTrading.readState,query,authRequired,requireAdmin:requireRole('admin'),legacyAdmin,tradesRouter,mailRouter,localTrading});
const app=await createTransferPreviewApp({saved,positions,clientDir,desktopDir,authRouter,authRequired,historyRouter,readState:localTrading.readState,quoteCheck:{candles:localTrading.candles},localTrading,siteAdminRouter,showReviewBanner:false,isReady:()=>databasesReady&&isDbReady()});
const server=app.listen(4005,'127.0.0.1',()=>console.log('[site-local] localhost:4005; isolated site-only book'));
const stopFeed=attachTransferPreviewFeed(server,{readState:localTrading.readState,authRequired});
let probing=false;
const databaseTimer=setInterval(async()=>{
 if(probing)return;probing=true;
 try{
  const ready=await probeSiteDatabases(()=>pool.query({text:'SELECT 1',query_timeout:5000}),()=>query({text:'SELECT 1',query_timeout:5000}));
  if(ready&&!databasesReady)console.log('[site-local] Database connections recovered');
  databasesReady=ready;
 }finally{probing=false;}
},5000);

let busy=false;
const timer=setInterval(async()=>{if(busy)return;busy=true;try{await localTrading.evaluateStops();}catch(e){console.error('[site-local] protective levels:',e.message);}finally{busy=false;}},3000);
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{clearInterval(timer);clearInterval(databaseTimer);stopFeed();server.close(async()=>{await pool.end();process.exit(0);});});
