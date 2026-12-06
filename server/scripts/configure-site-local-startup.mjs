import {readFile,writeFile,mkdir,copyFile,access} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {isIP} from 'node:net';
const container='mt5-account-test-display';
const script='/root/mt5-account-test/test-start.sh';
const profile='/root/mt5-account-test/profile-wine11';
const install=profile+'/drive_c/Program Files/MetaTrader 5 Alfa-Forex';
const ini=profile+'/drive_c/quote-provider-start.ini';
const backup='/root/mt5-backups/quote-autostart-'+new Date().toISOString().replace(/[:.]/g,'-');
const run=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000});
const info=JSON.parse(run('docker',['inspect',container]))[0];
if(!info.Mounts.some(m=>m.Source===script&&m.Destination==='/test-start.sh')||!info.Mounts.some(m=>m.Source===profile&&m.Destination==='/root/.mt5'))throw Error('Unexpected quote container mounts');
const processes=JSON.parse(run('pm2',['jlist']));
const service=processes.find(p=>p.name==='mt5-site-local-review');
if(!service||!/^terminal_migration_test_site_/.test(service.pm2_env.SITE_LOCAL_DATABASE||''))throw Error('Isolated site service must be running');
await access(install+'/MQL5/Experts/SocketBridgeEA.ex5');
const before=await readFile(script,'utf8');
const needle='wine "$WINEPREFIX/drive_c/Program Files/MetaTrader 5 Alfa-Forex/terminal64.exe" /portable &';
let updated=before;
if(!before.includes("'/config:C:\\quote-provider-start.ini'")){
 if(before.split(needle).length!==2)throw Error('Unexpected launch command; nothing changed');
 updated=before.replace(needle,String.raw`wine "$WINEPREFIX/drive_c/Program Files/MetaTrader 5 Alfa-Forex/terminal64.exe" /portable '/config:C:\quote-provider-start.ini' &`);
}
await mkdir(backup,{recursive:true,mode:0o700});
await copyFile(script,backup+'/test-start.sh');
let oldIni=null;try{oldIni=await readFile(ini);await writeFile(backup+'/quote-provider-start.ini',oldIni,{mode:0o600});}catch(e){if(e.code!=='ENOENT')throw e;}
const terminalConfigs=[];
for(const folder of ['config','Config']){
 const file=install+'/'+folder+'/terminal.ini';
 try{const data=await readFile(file);terminalConfigs.push({file,data});await writeFile(backup+'/'+folder+'-terminal.ini',data,{mode:0o600});}catch(e){if(e.code!=='ENOENT')throw e;}
}
console.log('BACKUP='+backup);
const configuration='[Charts]\r\nProfileLast=QuoteProviderAuto\r\n[Experts]\r\nEnabled=1\r\nAllowLiveTrading=0\r\nAllowDllImport=1\r\n[StartUp]\r\nExpert=SocketBridgeEA\r\nSymbol=EURUSDrfd\r\nPeriod=H1\r\n';
try{
 await mkdir(install+'/MQL5/Profiles/Charts/QuoteProviderAuto',{recursive:true});
 await writeFile(ini,configuration,{mode:0o600});
 // Keep the inode because the script is bind-mounted by Docker.
 await writeFile(script,updated);
 run('bash',['-n',script]);
 console.log('Перезапускаю только контейнер нового поставщика котировок…');
 run('docker',['restart',container]);
 let account,ip;
 for(let attempt=0;attempt<90;attempt++){
  try{
   ip=run('docker',['inspect','-f','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',container]).trim();
   if(!isIP(ip))throw Error('No IP');
   const response=await fetch('http://'+ip+':8890/v1/account',{signal:AbortSignal.timeout(2000)});
   account=await response.json();
   if(String(account.login)!=='2000138707')throw Error('Unexpected provider account');
   if(response.ok)break;
  }catch{account=null;}
  if(attempt%10===0)console.log('Ожидаю автоматический запуск советника…');
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 if(!account)throw Error('Quote EA did not start automatically');
 console.log('EA_AUTOSTART_OK login='+account.login);
 run('pm2',['restart','mt5-site-local-review']);
 let ready=false;
 for(let i=0;i<30;i++){
  try{const response=await fetch('http://127.0.0.1:4005/api/transfer/feed-status',{signal:AbortSignal.timeout(3000)});if(response.ok){ready=true;break;}}catch{}
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 if(!ready)throw Error('Site did not recover after provider restart');
 try{await copyFile('/root/.pm2/dump.pm2',backup+'/pm2-dump.json');}catch(e){if(e.code!=='ENOENT')throw e;}
 run('pm2',['save']);
 console.log('SITE_AUTOSTART_CHECK_OK — EA and isolated service recovered; PM2 list saved');
 console.log('Production services and old broker account were not restarted.');
}catch(error){
 await writeFile(script,before);
 for(const {file,data} of terminalConfigs)await writeFile(file,data);
 if(oldIni)await writeFile(ini,oldIni);
 // No account credentials or investor data were changed.
 try{run('docker',['restart',container]);run('pm2',['restart','mt5-site-local-review']);}catch{}
 console.error('AUTOSTART_CHECK_FAILED — previous launch script restored');throw error;
}
