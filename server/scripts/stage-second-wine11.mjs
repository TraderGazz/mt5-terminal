import {readFile,writeFile,mkdir,access,statfs,unlink} from 'node:fs/promises';
import {execFileSync,spawn} from 'node:child_process';
import {isIP} from 'node:net';
import {createServer} from 'node:net';
import dotenv from 'dotenv';
import pg from 'pg';
import {inspectSecondWineStage,secondWineLaunchScript,prepareSecondStartup} from '../services/second-wine-stage.js';
if(process.platform!=='linux'||process.getuid()!==0)throw Error('Use root on the MT5 server');
const capture=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',timeout:15000,maxBuffer:8*1024*1024});
async function run(command,args){await new Promise((resolve,reject)=>{const p=spawn(command,args,{stdio:'inherit'});p.once('error',reject);p.once('exit',code=>code===0?resolve():reject(Error(command+' failed '+code)));});}
const old=JSON.parse(capture('docker',['inspect','mt5-terminal-mt52']))[0];
const working=JSON.parse(capture('docker',['inspect','mt5-account-test-display']))[0];
const plan=inspectSecondWineStage(old,working);
if(!capture('docker',['run','--rm','--entrypoint','wine',plan.image,'--version']).trim().startsWith('wine-11.'))throw Error('Working image must use Wine 11');
const install=plan.profile+'/drive_c/Program Files/MetaTrader 5 Alfa-Forex';
await access(install+'/terminal64.exe');await access(install+'/MQL5/Experts/SocketBridgeEA.ex5');
const ini=await readFile(install+'/startup.ini');
const startup=prepareSecondStartup(ini,old.Config.Env);
const login=startup.login;
const config=dotenv.parse(await readFile('/var/www/terminal2/server/.env'));
const databaseUrl=new URL(config.DATABASE_URL);
if(databaseUrl.hostname!=='127.0.0.1'||databaseUrl.port!=='5433'||databaseUrl.pathname!=='/terminal')throw Error('Expected the verified second database on localhost:5433/terminal');
const db=new pg.Client({connectionString:config.DATABASE_URL,connectionTimeoutMillis:5000});
try{await db.connect();const {rows}=await db.query('SELECT account_number FROM accounts WHERE account_number=$1',[login]);if(rows.length!==1)throw Error('Startup account does not match second site database');}finally{await db.end();}
const name='mt5-second-wine11-review';
const names=capture('docker',['ps','-a','--format','{{.Names}}']).split(/\r?\n/);if(names.includes(name))throw Error('Stage container already exists; inspect it instead of creating another copy');
await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(6083,'127.0.0.1',()=>s.close(resolve));});
const bytes=Number(capture('du',['-sb',plan.profile]).split(/\s+/)[0]);const disk=await statfs('/root');
if(!Number.isFinite(bytes)||Number(disk.bavail)*Number(disk.bsize)<bytes+1024**3)throw Error('Not enough space for a separate profile plus 1 GiB reserve');
const directory='/root/mt5-second-wine11/stage-'+new Date().toISOString().replace(/[:.]/g,'-');
await mkdir(directory,{recursive:true,mode:0o700});
const profile=directory+'/profile',script=directory+'/start.sh',environment=directory+'/container.env';
await mkdir(profile,{mode:0o700});
await writeFile(directory+'/original-container.json',JSON.stringify(old,null,2),{mode:0o600});
await writeFile(script,secondWineLaunchScript(),{mode:0o700});capture('bash',['-n',script]);
await writeFile(environment,plan.password+'\n',{mode:0o600});
const manifest={directory,container:name,original:'mt5-terminal-mt52',originalProfile:plan.profile,profile,expectedLogin:login,port:6083,phase:'prepared'};
const save=()=>writeFile(directory+'/stage.json',JSON.stringify(manifest,null,2),{mode:0o600});await save();
let stopped=false,created=false;
try{
 console.log('STAGE='+directory);console.log('EXPECTED_SECOND_LOGIN='+login);
 stopped=true;await run('docker',['stop','mt5-terminal-mt52']);
 // cp -a preserves Wine drive symlinks verbatim; the original volume is never mounted writable in the new container.
 await run('cp',['-a','--',plan.profile+'/.',profile+'/']);
 // Replace only the copied file, even if the old startup.ini was a symlink.
 const copiedIni=profile+'/drive_c/Program Files/MetaTrader 5 Alfa-Forex/startup.ini';
 await unlink(copiedIni);await writeFile(copiedIni,startup.content,{mode:0o600});

 await run('docker',['create','--name',name,'--restart','unless-stopped','--network','bridge','--shm-size','1g','-p','127.0.0.1:6083:6080','--env-file',environment,'--mount','type=bind,src='+profile+',dst=/root/.mt5','--mount','type=bind,src='+script+',dst=/test-start.sh,readonly','--mount','type=bind,src='+plan.data+',dst=/opt/data,readonly','--entrypoint','/bin/bash',plan.image,'/test-start.sh']);created=true;
 await run('docker',['start',name]);manifest.phase='running';await save();
 let bridgeReady=false;
 for(let attempt=0;attempt<60;attempt++){
  try{
   const info=JSON.parse(capture('docker',['inspect',name]))[0];const ip=info.NetworkSettings.Networks.bridge?.IPAddress;
   if(!isIP(ip))throw Error('Waiting for network');
   const response=await fetch('http://'+ip+':8890/v1/account',{signal:AbortSignal.timeout(1500)});const account=await response.json();
   if(response.ok&&String(account.login)===login){bridgeReady=true;manifest.ip=ip;break;}
  }catch{}
  if(attempt%10===0)console.log('Waiting for the second MT5 startup on Wine 11...');
  await new Promise(r=>setTimeout(r,1000));
 }
 manifest.phase=bridgeReady?'bridge-verified':'needs-vnc';await save();
 console.log(bridgeReady?'SECOND_WINE11_BRIDGE_OK':'SECOND_WINE11_NEEDS_VNC');
 console.log('STAGE='+directory);console.log('Review desktop: localhost:6083; VNC password is unchanged.');
 console.log('Second website configuration and database were not changed. Primary containers were not restarted.');
}catch(error){
 manifest.phase='failed';await save();
 if(created)try{await run('docker',['stop',name]);}catch{}
 if(stopped)try{await run('docker',['start','mt5-terminal-mt52']);}catch{}
 throw error;
}
