import dotenv from 'dotenv';
import pg from 'pg';
import {readFile,mkdir,writeFile,open,stat,realpath} from 'node:fs/promises';
import {execFileSync,spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ticketRepairFinancialDigest,repairLongSiteTickets} from '../services/site-local-tickets.js';
dotenv.config({path:fileURLToPath(new URL('../.env',import.meta.url)),quiet:true});
const [database]=process.argv.slice(2);
if(process.platform!=='linux'||process.getuid()!==0||await realpath(process.cwd())!=='/var/www/terminal'||!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Use root in the first terminal project with its dedicated site database');
const url=new URL(process.env.DATABASE_URL);if(url.pathname!=='/terminal')throw Error('First terminal project required');url.pathname='/'+database;
const list=JSON.parse(execFileSync('pm2',['jlist'],{encoding:'utf8'}));
const processInfo=list.find(p=>p.name==='mt5-site-local-review');
if(processInfo?.pm2_env.SITE_LOCAL_DATABASE!==database||processInfo.pm2_env.status!=='online')throw Error('Expected the active site-local service and matching database');
const directory='/root/mt5-backups/session-tickets-'+new Date().toISOString().replace(/[:.]/g,'-');
await mkdir(directory,{mode:0o700});
const client=new pg.Client({connectionString:url.href});let stopped=false,inTransaction=false,committed=false;
async function run(command,args,stdout='inherit'){
 await new Promise((resolve,reject)=>{const child=spawn(command,args,{stdio:['ignore',stdout,'inherit']});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error(command+' failed '+code)));});
}
try{
 await client.connect();stopped=true;await run('pm2',['stop','mt5-site-local-review']);
 const dump=await open(directory+'/site-before.dump','wx',0o600);
 try{await run('docker',['exec','mt5-terminal-db','pg_dump','-U','terminal','-d',database,'-Fc'],dump.fd);}finally{await dump.close();}
 if((await stat(directory+'/site-before.dump')).size<100)throw Error('Empty database backup');
 await client.query('BEGIN');inTransaction=true;
 const {rows:[saved]}=await client.query('SELECT id FROM transfer_snapshots ORDER BY id DESC LIMIT 1');if(!saved)throw Error('Snapshot absent');
 const before=await ticketRepairFinancialDigest(client);
 const mapping=await repairLongSiteTickets(client,saved.id);
 const after=await ticketRepairFinancialDigest(client);if(before!==after)throw Error('Financial data changed; transaction will roll back');
 await writeFile(directory+'/ticket-map.json',JSON.stringify({database,mapping,before,after},null,2),{mode:0o600});
 await client.query('COMMIT');inTransaction=false;committed=true;
 console.log('BACKUP='+directory);console.log('TICKETS_REPAIRED='+mapping.length);console.log('FINANCIAL_DATA_UNCHANGED');
}catch(error){if(inTransaction)await client.query('ROLLBACK');console.error('REPAIR_STOPPED: '+error.message);process.exitCode=1;}
finally{
 await client.end();
 if(stopped){await run('pm2',['restart','mt5-site-local-review']);
  let ready=false;for(let i=0;i<30;i++){try{const r=await fetch('http://127.0.0.1:4005/api/health',{signal:AbortSignal.timeout(1000)});if(r.ok&&(await r.json()).source?.siteLocal){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
  if(!ready)throw Error('Inspect site-local service logs; do not restore an old financial database');
 }
}
if(committed)console.log('SESSION_TICKETS_READY - refresh both versions; sign out and in to record the client IP');
