import {createHash} from 'node:crypto';
export const comparisonTables=['trades','accounts','position_overrides','account_overrides','users','app_settings','sync_settings','closed_trade_edits'];
export async function databaseFingerprint(client){
 const result={};
 for(const table of comparisonTables){
  const {rows:[exists]}=await client.query('SELECT to_regclass($1) IS NOT NULL AS present',['public.'+table]);
  if(!exists.present)throw Error('Required table missing: '+table);
  const {rows}=await client.query(`SELECT (to_jsonb(t)-'updated_at'-'synced_at') AS data FROM ${table} t ORDER BY (to_jsonb(t)-'updated_at'-'synced_at')::text`);
  result[table]={rows:rows.length,hash:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};
 }
 return result;
}
export function assertFingerprints(source,target){
 const changed=comparisonTables.filter(t=>JSON.stringify(source[t])!==JSON.stringify(target[t]));
 if(changed.length)throw Error('Source/copy differ: '+changed.join(', ')+'. Nothing switched; do not overwrite either database.');
}
export function assertAccount(expected,actual,label){
 for(const key of ['balance','equity','margin','freeMargin','marginLevel','floatingProfit']){
  if(expected?.[key]==null||actual?.[key]==null||!Number.isFinite(Number(expected?.[key]))||!Number.isFinite(Number(actual?.[key]))||Math.abs(Number(expected[key])-Number(actual[key]))>0.011)throw Error(label+' account differs: '+key);
 }
}
export function assertPositions(expected,actual,label){
 const normalize=rows=>rows.map(p=>Object.fromEntries(['id','symbol','type','volume','openPrice','sl','tp'].map(k=>[k,p[k]??null]))).sort((a,b)=>a.id-b.id);
 if(!Array.isArray(actual)||JSON.stringify(normalize(expected))!==JSON.stringify(normalize(actual)))throw Error(label+' position tickets/parameters differ');
}
