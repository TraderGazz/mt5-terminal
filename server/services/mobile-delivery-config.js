import {inspectPrimaryConfig} from './site-local-cutover-config.js';
export const timingFormat=String.raw`# terminal-mobile-timing-v1
map $uri $terminal_mobile_timing_enabled {
    default 0;
    ~^/mobile/ 1;
    ~^/api/(account|positions|quote-list|auth/me|transfer/feed-status)(/|$) 1;
}
log_format terminal_mobile_timing_v1 escape=json '{"time":"$time_iso8601","host":"$host","uri":"$uri","status":$status,"bytes":$body_bytes_sent,"request_s":$request_time,"upstream_s":"$upstream_response_time","complete":"$request_completion","protocol":"$server_protocol","connection":"$connection","agent":"$http_user_agent"}';
`;
export function mobileDeliveryConfig(source){
 const {index,ssl}=inspectPrimaryConfig(source);
 if(!source.includes('site-local-primary-20261206')||!source.includes('127.0.0.1:4005'))throw Error('Expected the active independent primary site');
 let head=source.slice(0,ssl),tail=source.slice(ssl);
 if(!head.includes('http2 on;')){
  if(/http2\s+off;/.test(head))head=head.replace(/http2\s+off;/,'http2 on;');
  else head=head.slice(0,index)+head.slice(index).replace('server_name mt5-alfatrader.ru www.mt5-alfatrader.ru;','server_name mt5-alfatrader.ru www.mt5-alfatrader.ru;\n    http2 on;');
 }
 if(!head.includes('access_log /var/log/nginx/mt5-mobile-timing.log ')){
  // Keep the normal access log as well: a server-level log overrides inheritance.
  const preserve=/\baccess_log\s/.test(head)?'':'    access_log /var/log/nginx/access.log;\n';
  head=head.replace('http2 on;','http2 on;\n'+preserve+'    access_log /var/log/nginx/mt5-mobile-timing.log terminal_mobile_timing_v1 if=$terminal_mobile_timing_enabled;');
 }
 return head+tail;
}
