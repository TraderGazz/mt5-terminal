const NAME='server_name mt5-alfatrader.ru www.mt5-alfatrader.ru;';
export function inspectPrimaryConfig(source){
 const index=source.indexOf(NAME),start=source.lastIndexOf('server {',index);
 if(index<0||start<0||source.slice(0,start).trim()||source.indexOf(NAME,index+NAME.length)<0)throw Error('Unexpected primary domain configuration');
 const ssl=source.indexOf('listen 443 ssl;',index),next=source.indexOf('server {',index);
 if(ssl<0||(next>=0&&next<ssl)||!source.includes('/etc/letsencrypt/live/mt5-alfatrader.ru/fullchain.pem')||source.includes('server_name mt-trader.ru'))throw Error('Unexpected HTTPS configuration');
 return {start,index,ssl};
}
export function maintenanceConfig(source){
 inspectPrimaryConfig(source);
 return source.replace(NAME,NAME+'\n    # Primary cutover: temporary maintenance\n    add_header X-Terminal-Route maintenance-20261206 always;\n    add_header Retry-After 60 always;\n    return 503;');
}
export function primarySiteConfig(source,{readOnly=false}={}){
 const {start,ssl}=inspectPrimaryConfig(source);
 let rules=`server {
    ${NAME}
    # site-local-primary-20261206
    add_header X-Terminal-Route site-local-${readOnly?'readonly':'open'}-20261206 always;
    location = / { root /var/www/terminal/platform-gate; try_files /index.html =404; add_header Cache-Control "no-store" always; }
    location = /mobile { return 301 /mobile/; }
    location = /pc { return 301 /pc/; }
    location ~ ^/(favicon\\.png|manifest\\.webmanifest|mt5-logo\\.png)$ { root /var/www/terminal/platform-gate; }
`;
 if(readOnly)for(const method of ['POST','PATCH','PUT','DELETE'])rules+='    if ($request_method = '+method+') { return 503; }\n';
 for(const prefix of ['mobile/','pc/','api/'])rules+=`    location /${prefix} {
        proxy_pass http://127.0.0.1:4005/${prefix};
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 3s;
        proxy_read_timeout 60s;
    }
`;
 rules+=`    location /ws {
        proxy_pass http://127.0.0.1:4005/ws;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 75s;
    }
    location / { return 404; }
    `;
 return source.slice(0,start)+rules+source.slice(ssl);
}
