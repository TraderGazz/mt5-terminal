const transientCodes=new Set(['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','EPIPE','57P01','57P02','57P03','08000','08001','08003','08006','53300']);
export function transientDatabaseError(error){
 return transientCodes.has(error?.code)||/^(Connection terminated(?: unexpectedly| due to connection timeout)?|Connection timeout|timeout exceeded when trying to connect|Query read timeout)$/i.test(error?.message||'');
}
export async function waitForSiteDatabase(operation,{attempts=60,pause=()=>new Promise(r=>setTimeout(r,2000)),now=Date.now,maxMs=180000,log=message=>console.log(message)}={}){
 const started=now();
 for(let attempt=1;;attempt++){
  try{return await operation();}catch(error){
   if(!transientDatabaseError(error)||attempt>=attempts||now()-started>=maxMs)throw error;
   if(attempt===1||attempt%10===0)log('[site-local] Waiting for PostgreSQL, attempt '+attempt+' ('+(error.code||'connection unavailable')+')');
   await pause();
  }
 }
}
export async function probeSiteDatabases(localQuery,sharedQuery){
 const results=await Promise.allSettled([Promise.resolve().then(localQuery),Promise.resolve().then(sharedQuery)]);
 return results.every(r=>r.status==='fulfilled');
}
