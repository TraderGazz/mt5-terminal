import {retainMobileAssets} from '../services/retain-mobile-assets.js';
import dotenv from 'dotenv';
import pg from 'pg';
import {readFile,mkdir,open,stat,realpath} from 'node:fs/promises';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
dotenv.config({path:fileURLToPath(new URL('../.env',import.meta.url)),quiet:true});
const [database]=process.argv.slice(2);
if(process.platform!=='linux'||process.getuid()!==0||await realpath(process.cwd())!=='/var/www/terminal'||!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Use root in the active terminal project');
const url=new URL(process.env.DATABASE_URL);if(url.pathname!=='/terminal')throw Error('First terminal project required');url.pathname='/'+database;
const info=JSON.parse(execFileSync('pm2',['jlist'],{encoding:'utf8'})).find(p=>p.name==='mt5-site-local-review');
if(info?.pm2_env.SITE_LOCAL_DATABASE!==database||info.pm2_env.status!=='online'||!info.pm2_env.SITE_LOCAL_CLIENT_DIR)throw Error('Expected the active site-local database');
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const directory='/root/mt5-backups/mobile-recovery-'+stamp;
const clientDir='/root/mt5-account-test/site-local-review/releases/mobile-recovery-'+stamp+'/preview-client';
await mkdir(directory,{mode:0o700});await mkdir(clientDir,{recursive:true,mode:0o700});
async function run(command,args,{stdout='inherit',env=process.env}={}){await new Promise((resolve,reject)=>{const p=spawn(command,args,{env,stdio:['ignore',stdout,'inherit']});p.once('error',reject);p.once('exit',code=>code===0?resolve():reject(Error(command+' failed '+code)));});}
// Build next to the active release; never empty the files currently served to users.
await run('npm',['--workspace','client','run','build','--','--outDir',clientDir,'--emptyOutDir'],{env:{...process.env,VITE_DATA_SOURCE:'api',VITE_SITE_LOCAL_QUOTES:'true',VITE_API_URL:'/api',VITE_WS_URL:'',VITE_SYMBOL:'EURUSDrfd',VITE_VIEWER_CAN_CLOSE:'false',VITE_DEPOSIT_LEDGER_ENABLED:'true'}});
await retainMobileAssets(info.pm2_env.SITE_LOCAL_CLIENT_DIR,clientDir);
const db=new pg.Client({connectionString:url.href});
try{
 await db.connect();
 const dump=await open(directory+'/site-before.dump','wx',0o600);
 try{await run('docker',['exec','mt5-terminal-db','pg_dump','-U','terminal','-d',database,'-Fc'],{stdout:dump.fd});}finally{await dump.close();}
 if((await stat(directory+'/site-before.dump')).size<100)throw Error('Empty database backup');
 await db.query(await readFile(new URL('../../database/migrations/021_history_maintenance.sql',import.meta.url),'utf8'));
}finally{await db.end();}
let changed=false;
try{
 changed=true;
 await run('pm2',['restart','mt5-site-local-review','--update-env'],{env:{...process.env,SITE_LOCAL_CLIENT_DIR:clientDir}});
 let ready=false;for(let i=0;i<30;i++){try{const r=await fetch('http://127.0.0.1:4005/api/health',{signal:AbortSignal.timeout(1000)});if(r.ok&&(await r.json()).source?.siteLocal){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
 if(!ready)throw Error('New service failed its health check');
}catch(error){
 if(changed)await run('pm2',['restart','mt5-site-local-review','--update-env'],{env:{...process.env,SITE_LOCAL_CLIENT_DIR:info.pm2_env.SITE_LOCAL_CLIENT_DIR}});
 throw error;
}
await run('pm2',['save']);
console.log('BACKUP='+directory);console.log('MOBILE_RECOVERY_READY - corrected asset responses, service-worker cache and startup recovery installed');
