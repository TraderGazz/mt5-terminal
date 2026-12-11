const phases=new Set(['boot','nav-dns','nav-connect','nav-tls','nav-wait','nav-body','data-request','data-headers','data-body','data-error','pointer','tap','route','history-module','history-request','history-headers','history-body','history-response','history-error','history-render','history-paint']);
const routes=new Set(['/','/trade','/history','/settings','/chart','/history/period','other']);
export function createMobileTrace({log=entry=>console.log('[mobile-trace]',JSON.stringify(entry)),now=Date.now}={}){
 let minute=0,count=0;
 return (req,res)=>{
  const window=Math.floor(now()/60000);if(window!==minute){minute=window;count=0;}
  if(++count>120)return res.sendStatus(429);
  const data=req.body;
  if(!data||typeof data.trace!=='string'||!/^[a-f0-9]{16}$/.test(data.trace)||!Array.isArray(data.events)||!data.events.length||data.events.length>20)return res.sendStatus(400);
  const events=[];
  for(const item of data.events){
   if(!item||!phases.has(item.phase)||!routes.has(item.route)||!Number.isFinite(item.ms)||item.ms<0||item.ms>86400000)return res.sendStatus(400);
   const event={phase:item.phase,route:item.route,ms:item.ms};
   for(const name of ['elapsed','rows','bytes','request'])if(item[name]!==undefined){if(!Number.isFinite(item[name])||item[name]<0||item[name]>100000000)return res.sendStatus(400);event[name]=item[name];}
   events.push(event);
  }
  log({trace:data.trace,events});res.sendStatus(204);
 };
}
