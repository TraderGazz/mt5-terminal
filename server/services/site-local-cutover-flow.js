// After release, reverting to the old book could discard new user operations.
export async function runPrimaryCutover(steps){
 let changed=false,released=false;
 try{
  await steps.preflight();
  changed=true;
  await steps.maintenance();
  await steps.freezeAndBackup();
  await steps.readOnly();
  await steps.verify();
  await steps.saveStartup();
  await steps.release(()=>{released=true;});
  await steps.complete();
 }catch(error){
  if(changed&&!released){
   try{await steps.rollback();}catch(rollbackError){throw new AggregateError([error,rollbackError],'Cutover failed and rollback needs attention');}
  }
  if(released)error.publicWritesMayBeEnabled=true;
  throw error;
 }
}

// A successful `systemctl reload` does not mean Nginx's new workers are ready.
export async function waitForNginxRoute(probe,route,{attempts=30,pause=()=>new Promise(r=>setTimeout(r,500))}={}){
 const wanted=route==='original'?null:route==='maintenance'?'maintenance-20261206':'site-local-'+route+'-20261206';
 const status=route==='maintenance'?503:200;
 let last='no response';
 for(let i=0;i<attempts;i++){
  try{
   const response=await probe();
   const marker=response.match(/^x-terminal-route:\s*([^\r\n]+)/im)?.[1]?.trim()||null;
   const code=Number(response.match(/status:(\d{3})/)?.[1]);
   if(marker===wanted&&code===status)return;
   last='HTTP '+code+', route '+(marker||'original');
  }catch{last='probe unavailable';}
  if(i+1<attempts)await pause();
 }
 throw Error('Nginx did not activate '+route+' route: '+last);
}
