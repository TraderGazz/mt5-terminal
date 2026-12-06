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
