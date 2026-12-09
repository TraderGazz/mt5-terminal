import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {mobileDeliveryConfig,timingFormat} from '../services/mobile-delivery-config.js';
const original=`server {
 server_name mt5-alfatrader.ru www.mt5-alfatrader.ru;
 # site-local-primary-20261206
 location /api/ { proxy_pass http://127.0.0.1:4005/api/; }
 listen 443 ssl;
 ssl_certificate /etc/letsencrypt/live/mt5-alfatrader.ru/fullchain.pem;
}
server {
 listen 80;
 server_name mt5-alfatrader.ru www.mt5-alfatrader.ru;
 return 301 https://$host$request_uri;
}
`;
test('delivery config enables HTTP/2 idempotently and retains certificates, redirects and ordinary access logs',()=>{
 const changed=mobileDeliveryConfig(original);assert.match(changed,/http2 on;/);assert.match(changed,/access_log \/var\/log\/nginx\/access\.log;/);
 assert.equal(changed.slice(changed.indexOf('listen 443 ssl;')),original.slice(original.indexOf('listen 443 ssl;')));
 assert.equal(mobileDeliveryConfig(changed),changed);
 assert.throws(()=>mobileDeliveryConfig(original.replaceAll('mt5-alfatrader.ru','other.ru')));
 assert.ok(!timingFormat.includes('$request_uri'));assert.ok(!timingFormat.includes('$args'));assert.ok(!timingFormat.includes('$http_authorization'));assert.ok(!timingFormat.includes('$remote_addr'));assert.ok(!timingFormat.includes('$request_body'));
 assert.match(timingFormat,/\$request_completion/);assert.match(timingFormat,/\$request_time/);
});
const source=(await readFile(new URL('../scripts/configure-mobile-delivery.mjs',import.meta.url),'utf8')).replace(/^import .*;$/gm,'');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
function fixture(failNginx=false){
 const config='/etc/nginx/sites-available/terminal';const files=new Map([[config,original],['/etc/nginx/nginx.conf','include /etc/nginx/conf.d/*.conf;']]);const calls=[];let failed=false;
 const list=[{name:'mt5-site-local-review',pid:20,pm2_env:{status:'online'}},{name:'mt5-terminal-api-2',pid:10,pm2_env:{status:'online'}}];
 const read=async p=>{if(!files.has(p))throw Object.assign(Error('Missing'),{code:'ENOENT'});return files.get(p);};
 const exec=(cmd,args)=>{calls.push([cmd,...args]);if(cmd==='pm2')return JSON.stringify(list);return '';};
 const spawn=(cmd,args)=>{calls.push([cmd,...args]);const fail=failNginx&&!failed&&cmd==='nginx';if(fail)failed=true;const p={once(name,fn){if(name==='exit')queueMicrotask(()=>fn(fail?1:0));return p;}};return p;};
 const open=async p=>({async close(){},async writeFile(){}});
 const fetch=async(url,options)=>({ok:true,json:async()=>({source:{siteLocal:true}}),text:async()=>'<script src="/mobile/assets/index-test.js"></script>',headers:{get:()=>url.includes('/assets/')?'public, max-age=31536000, immutable':'no-store'}});
 const tls={connect:()=>{const socket={alpnProtocol:'h2',setTimeout(){},once(name,fn){if(name==='secureConnect')queueMicrotask(fn);return socket;},end(){}};return socket;}};
 const execute=()=>new AsyncFunction('readFile','writeFile','mkdir','open','realpath','unlink','execFileSync','spawnSync','spawn','tls','mobileDeliveryConfig','timingFormat','process','fetch','console','setTimeout',source)(read,async(p,data)=>files.set(p,data),async()=>{},open,async p=>p==='/etc/nginx/sites-enabled/terminal'?config:p,async p=>files.delete(p),exec,()=>({status:0,stdout:'',stderr:'--with-http_v2_module'}),spawn,tls,mobileDeliveryConfig,timingFormat,{platform:'linux',getuid:()=>0,cwd:()=>'/var/www/terminal'},fetch,{log(){}},fn=>fn());
 return {execute,files,calls,config};
}
test('failed nginx validation restores configuration before any application restart',async()=>{
 const f=fixture(true);await assert.rejects(f.execute(),/nginx failed/);
 assert.equal(f.files.get(f.config),original);assert.equal(f.files.has('/etc/nginx/conf.d/terminal-mobile-timing.conf'),false);
 assert.ok(!f.calls.some(c=>c[0]==='pm2'&&c[1]==='restart'));
});
test('delivery deployment restarts only the primary application and verifies cache policy and HTTP/2',async()=>{
 const f=fixture();await f.execute();
 const restarts=f.calls.filter(c=>c[0]==='pm2'&&c[1]==='restart');assert.deepEqual(restarts,[['pm2','restart','mt5-site-local-review']]);
 assert.match(f.files.get(f.config),/http2 on/);assert.equal(f.files.get('/etc/nginx/conf.d/terminal-mobile-timing.conf'),timingFormat);
});
