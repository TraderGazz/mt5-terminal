import dotenv from 'dotenv';
import pg from 'pg';
import {mkdir,open,stat,writeFile,realpath} from 'node:fs/promises';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
dotenv.config({path:fileURLToPath(new URL('../.env',import.meta.url)),quiet:true});
const [database]=process.argv.slice(2);
if(process.platform!=='linux'||process.getuid()!==0||await realpath(process.cwd())!=='/var/www/terminal'||!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Use root in the active terminal project');
const url=new URL(process.env.DATABASE_URL);if(url.pathname!=='/terminal')throw Error('First terminal project required');url.pathname='/'+database;
const info=JSON.parse(execFileSync('pm2',['jlist'],{encoding:'utf8'})).find(p=>p.name==='mt5-site-local-review');
if(info?.pm2_env.SITE_LOCAL_DATABASE!==database)throw Error('Database does not match the active site');
const directory='/root/mt5-backups/branding-'+new Date().toISOString().replace(/[:.]/g,'-');await mkdir(directory,{mode:0o700});
const client=new pg.Client({connectionString:url.href});let tx=false;
try{
 await client.connect();
 const dump=await open(directory+'/site-before.dump','wx',0o600);
 try{await new Promise((resolve,reject)=>{const p=spawn('docker',['exec','mt5-terminal-db','pg_dump','-U','terminal','-d',database,'-Fc'],{stdio:['ignore',dump.fd,'inherit']});p.once('error',reject);p.once('exit',code=>code===0?resolve():reject(Error('Database backup failed')));});}finally{await dump.close();}
 if((await stat(directory+'/site-before.dump')).size<100)throw Error('Empty database backup');
 await client.query('BEGIN');tx=true;
 const {rows:[saved]}=await client.query('SELECT source_login,target_login FROM transfer_snapshots ORDER BY id DESC LIMIT 1');
 if(!saved||!/^\d+$/.test(saved.target_login))throw Error('Valid snapshot required');
 const {rows:[before]}=await client.query('SELECT * FROM accounts WHERE account_number=$1 FOR UPDATE',[saved.source_login]);
 if(!before)throw Error('Branding account row absent');
 await writeFile(directory+'/branding-before.json',JSON.stringify(before,null,2),{mode:0o600});
 await client.query("UPDATE accounts SET display_login=$1,updated_at=now() WHERE account_number=$2 AND (display_login IS NULL OR display_login='' OR display_login=$2)",[saved.target_login,saved.source_login]);
 const {rows:[after]}=await client.query('SELECT * FROM accounts WHERE account_number=$1',[saved.source_login]);
 for(const field of Object.keys(before))if(!['display_login','updated_at'].includes(field)&&JSON.stringify(before[field])!==JSON.stringify(after[field]))throw Error('Unexpected account change: '+field);
 await client.query('COMMIT');tx=false;
 console.log('BACKUP='+directory);console.log('BRANDING_PREPARED - financial fields unchanged; restart site-local service');
}catch(e){if(tx)await client.query('ROLLBACK');console.error(e.message);process.exitCode=1;}finally{await client.end();}
