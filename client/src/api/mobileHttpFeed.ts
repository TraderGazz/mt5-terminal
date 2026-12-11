export function preferHttpSnapshot(userAgent:string,primary:boolean,override:string|null=null){
 if(!primary)return false;
 if(override==='1')return true;if(override==='0')return false;
 return /AppleWebKit/.test(userAgent)&&/iPhone|iPad|iPod|Macintosh/.test(userAgent)&&!/CriOS|FxiOS|EdgiOS|Chrome\/|Chromium|Edg\//.test(userAgent);
}
type Snapshot={account:unknown;positions:unknown[]};
export function createMobileHttpFeed(options:{load:(signal:AbortSignal)=>Promise<Snapshot>;receive:(data:Snapshot)=>void;failed:()=>void;needed:()=>boolean;visible?:()=>boolean;intervalMs?:number;timeoutMs?:number}){
 let running=false,timer:ReturnType<typeof setTimeout>|undefined,active:AbortController|null=null;
 const interval=options.intervalMs??3000;
 function schedule(){if(running&&options.needed())timer=setTimeout(()=>{timer=undefined;void poll();},interval);}
 async function poll(){
  if(!running||active||!options.needed())return;
  if(options.visible&&!options.visible()){schedule();return;}
  const controller=new AbortController();active=controller;
  const timeout=setTimeout(()=>controller.abort(),options.timeoutMs??12000);
  try{
   const data=await options.load(controller.signal);
   if(!data||typeof data.account!=='object'||data.account===null||!Array.isArray(data.positions))throw Error('Invalid snapshot');
   if(running&&active===controller)options.receive(data);
  }catch{if(running&&active===controller)options.failed();}
  finally{clearTimeout(timeout);if(active===controller){active=null;schedule();}}
 }
 return {
  start(){running=true;if(!active){if(timer!==undefined)clearTimeout(timer);timer=undefined;void poll();}},
  stop(){running=false;if(timer!==undefined)clearTimeout(timer);timer=undefined;const previous=active;active=null;previous?.abort();},
 };
}
