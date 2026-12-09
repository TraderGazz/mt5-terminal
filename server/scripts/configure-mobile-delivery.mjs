import {readFile,writeFile,mkdir,open,realpath,unlink} from 'node:fs/promises';
import {execFileSync,spawnSync,spawn} from 'node:child_process';
import tls from 'node:tls';
import {mobileDeliveryConfig,timingFormat} from '../services/mobile-delivery-config.js';
if(process.platform!=='linux'||process.getuid()!==0||await realpath(process.cwd())!=='/var/www/terminal')throw Error('Run as root in /var/www/terminal');
const capture=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',timeout:15000});
async function run(command,args){await new Promise((resolve,reject)=>{const p=spawn(command,args,{stdio:'inherit'});p.once('error',reject);p.once('exit',code=>code===0?resolve():reject(Error(command+' failed '+code)));});}
const config=await realpath('/etc/nginx/sites-enabled/terminal');
if(!['/etc/nginx/sites-enabled/terminal','/etc/nginx/sites-available/terminal'].includes(config))throw Error('Unexpected primary configuration path');
const original=await readFile(config,'utf8'),updated=mobileDeliveryConfig(original);
const global=await readFile('/etc/nginx/nginx.conf','utf8');if(!/include\s+\/etc\/nginx\/conf\.d\/\*\.conf\s*;/.test(global))throw Error('Expected standard conf.d include');
const version=spawnSync('nginx',['-V'],{encoding:'utf8'});if(version.status!==0||!(version.stdout+version.stderr).includes('--with-http_v2_module'))throw Error('HTTP/2 module unavailable; configuration unchanged');
const list=JSON.parse(capture('pm2',['jlist'])),main=list.find(p=>p.name==='mt5-site-local-review'),second=list.find(p=>p.name==='mt5-terminal-api-2');
if(main?.pm2_env.status!=='online'||second?.pm2_env.status!=='online')throw Error('Expected both site services online');
const formatFile='/etc/nginx/conf.d/terminal-mobile-timing.conf';let previousFormat=null;
try{previousFormat=await readFile(formatFile,'utf8');if(!previousFormat.includes('# terminal-mobile-timing-v1'))throw Error('Unrecognized timing configuration');}catch(e){if(e.code!=='ENOENT')throw e;}
const backup='/root/mt5-backups/mobile-delivery-'+new Date().toISOString().replace(/[:.]/g,'-');await mkdir(backup,{mode:0o700});
await writeFile(backup+'/nginx-terminal.conf',original,{mode:0o600});if(previousFormat!==null)await writeFile(backup+'/timing-format.conf',previousFormat,{mode:0o600});
const log=await open('/var/log/nginx/mt5-mobile-timing.log','a',0o600);await log.close();
const lockFile='/root/mt5-account-test/site-local-review/delivery-update.lock';const lock=await open(lockFile,'wx',0o600);await lock.close();
async function health(){const r=await fetch('http://127.0.0.1:4005/api/health',{signal:AbortSignal.timeout(1500)});if(!r.ok||!(await r.json()).source?.siteLocal)throw Error('Primary service unavailable');}
async function negotiatedH2(){return new Promise((resolve,reject)=>{
 const socket=tls.connect({host:'127.0.0.1',port:443,servername:'mt5-alfatrader.ru',ALPNProtocols:['h2','http/1.1']});
 socket.setTimeout(3000,()=>socket.destroy(Error('TLS timeout')));socket.once('error',reject);socket.once('secureConnect',()=>{const protocol=socket.alpnProtocol;socket.end();protocol==='h2'?resolve():reject(Error('HTTP/2 not active yet'));});
});}
let changed=false;
try{
 if(await readFile(config,'utf8')!==original)throw Error('Primary config changed during preparation');
 changed=true;await writeFile(formatFile,timingFormat);await writeFile(config,updated);await run('nginx',['-t']);
 await run('pm2',['restart','mt5-site-local-review']);
 let ready=false;for(let i=0;i<30;i++){try{await health();ready=true;break;}catch{}await new Promise(r=>setTimeout(r,500));}if(!ready)throw Error('Primary service did not restart');
 const html=await(await fetch('http://127.0.0.1:4005/mobile/login')).text();const asset=html.match(/src=["']([^"']+\.js)["']/)?.[1];if(!asset?.startsWith('/mobile/assets/'))throw Error('Primary asset not found');
 const response=await fetch('http://127.0.0.1:4005'+asset,{method:'HEAD'});if(!response.ok||!response.headers.get('cache-control')?.includes('immutable'))throw Error('Immutable asset cache not active');
 const api=await fetch('http://127.0.0.1:4005/api/health');if(!api.headers.get('cache-control')?.includes('no-store'))throw Error('API must remain uncached');
 await run('systemctl',['reload','nginx']);
 let h2=false;for(let i=0;i<20;i++){try{await negotiatedH2();h2=true;break;}catch{}await new Promise(r=>setTimeout(r,500));}if(!h2)throw Error('HTTP/2 did not activate');
 const current=JSON.parse(capture('pm2',['jlist'])).find(p=>p.name==='mt5-terminal-api-2');if(current?.pid!==second.pid)throw Error('Second service changed independently; inspect it');
 await run('pm2',['save']);console.log('BACKUP='+backup);console.log('MOBILE_DELIVERY_READY - HTTP/2 active; hashed assets cached; API remains uncached; no UI controls added');console.log('TIMING_LOG=/var/log/nginx/mt5-mobile-timing.log');
}catch(error){
 if(changed){await writeFile(config,original);if(previousFormat===null)await unlink(formatFile);else await writeFile(formatFile,previousFormat);await run('nginx',['-t']);await run('systemctl',['reload','nginx']);}
 throw error;
}finally{await unlink(lockFile);}
