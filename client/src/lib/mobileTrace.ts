// Opt-in timings only. Never collect account data, URLs with queries or credentials.
type Phase = 'pointer'|'tap'|'route'|'history-module'|'history-request'|'history-headers'|'history-body'|'history-response'|'history-error'|'history-render'|'history-paint';
type Details = { elapsed?: number; rows?: number; bytes?: number };
let enabled: boolean | undefined, traceId='',timer: ReturnType<typeof setTimeout>|null=null;
let events: Array<Record<string, unknown>>=[];
function active(){
  if(enabled!==undefined)return enabled;
  try{
    const mode=new URLSearchParams(location.search).get('history_trace');
    if(mode==='0')sessionStorage.removeItem('history-trace-until');
    if(mode==='1')sessionStorage.setItem('history-trace-until',String(Date.now()+15*60*1000));
    enabled=Number(sessionStorage.getItem('history-trace-until'))>Date.now();
    if(enabled)traceId=Array.from(crypto.getRandomValues(new Uint8Array(8)),n=>n.toString(16).padStart(2,'0')).join('');
  }catch{enabled=false;}
  return enabled;
}
function flush(){
  timer=null;const batch=events.splice(0,20);
  try{
    const token=localStorage.getItem('terminal-auth-token');
    if(!token||!batch.length)return;
    void fetch('/api/mobile-trace',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({trace:traceId,events:batch}),keepalive:true}).catch(()=>{});
  }catch{/* Diagnostics must never delay navigation. */}
}
export function mobileTrace(phase: Phase,route=location.pathname,details: Details={}){
  if(!active()||events.length>=20)return;
  const normalized=route.replace(/^\/mobile/,'')||'/';
  events.push({phase,route:['/','/trade','/history','/settings','/chart','/history/period'].includes(normalized)?normalized:'other',ms:Math.round(performance.now()),...details});
  if(!timer)timer=setTimeout(flush,400);
}
