import {readFile,writeFile,mkdir,realpath} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {inspectPrimaryConfig} from '../services/site-local-cutover-config.js';
if(process.platform!=='linux'||process.getuid()!==0)throw Error('Use root on the terminal server');
const file=await realpath('/etc/nginx/sites-enabled/terminal');
if(!['/etc/nginx/sites-enabled/terminal','/etc/nginx/sites-available/terminal'].includes(file))throw Error('Unexpected config path');
const original=await readFile(file,'utf8');inspectPrimaryConfig(original);
const before='location = / { return 302 /mobile/trade; }';
const after='location = / { root /var/www/terminal/platform-gate; try_files /index.html =404; add_header Cache-Control "no-store" always; }';
if(!original.includes('site-local-primary-20261206')||original.split(before).length!==2)throw Error('Expected the current primary redirect exactly once');
const page=await readFile('/var/www/terminal/platform-gate/index.html','utf8');
if(!page.includes('id="card-mobile"')||!page.includes('id="card-pc"'))throw Error('Platform selector page missing');
const directory='/root/mt5-backups/platform-selector-'+new Date().toISOString().replace(/[:.]/g,'-');
await mkdir(directory,{mode:0o700});await writeFile(directory+'/nginx-terminal.conf',original,{mode:0o600});
const run=(command,args)=>execFileSync(command,args,{encoding:'utf8',timeout:15000});
try{
 await writeFile(file,original.replace(before,after));run('nginx',['-t']);run('systemctl',['reload','nginx']);
 let ready=false;
 for(let i=0;i<30;i++){
  const html=run('curl',['--noproxy','*','--fail','--silent','--show-error','--max-time','10','--resolve','mt5-alfatrader.ru:443:127.0.0.1','https://mt5-alfatrader.ru/']);
  if(html.includes('id="card-mobile"')&&html.includes('id="card-pc"')){ready=true;break;}
  await new Promise(r=>setTimeout(r,500));
 }
 if(!ready)throw Error('Platform selector not served after reload');
 console.log('BACKUP='+directory);console.log('PLATFORM_SELECTOR_READY - primary root now shows mobile and PC choices');
}catch(error){await writeFile(file,original);run('nginx',['-t']);run('systemctl',['reload','nginx']);throw error;}
