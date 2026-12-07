import {createHash} from 'node:crypto';
// Serialize allocations in this database, including allocations for other snapshots.
export async function nextCompactSiteTicket(client){
 await client.query('SELECT pg_advisory_xact_lock(2000138707, 1)');
 const {rows:[row]}=await client.query(`SELECT (GREATEST(COALESCE(MAX(ticket),0),1999999999)+1)::text AS ticket FROM (
  SELECT original_ticket AS ticket FROM transferred_positions
  UNION ALL SELECT ticket FROM trades UNION ALL SELECT position_id FROM trades UNION ALL SELECT order_ticket FROM trades
  UNION ALL SELECT ticket FROM deal_legs UNION ALL SELECT position_id FROM deal_legs UNION ALL SELECT order_ticket FROM deal_legs
 ) numbers WHERE ticket BETWEEN 1 AND 9999999999`);
 const ticket=Number(row.ticket);if(!Number.isSafeInteger(ticket)||ticket>9999999999)throw Error('Compact ticket range exhausted');
 return ticket;
}
export async function ticketRepairFinancialDigest(client){
 const tables={
  trades:"to_jsonb(t)-'ticket'-'position_id'-'order_ticket'",
  deal_legs:"to_jsonb(t)-'ticket'-'position_id'-'order_ticket'",
  transferred_positions:"(to_jsonb(t)-'original_ticket'-'model') || jsonb_build_object('model',(model-'originalTicket'-'raw'-'view') || jsonb_build_object('raw',(model->'raw')-'id'-'ticket','view',(model->'view')-'id'-'ticket'))",
  site_local_sessions:'to_jsonb(t)',site_local_settlements:'to_jsonb(t)',transferred_position_closures:'to_jsonb(t)',closed_trade_edits:'to_jsonb(t)',
  position_overrides:"to_jsonb(t)-'ticket'",site_local_open_requests:"to_jsonb(t)-'ticket'",
  accounts:'to_jsonb(t)',account_overrides:'to_jsonb(t)',transfer_snapshots:'to_jsonb(t)'
 };
 const hash=createHash('sha256');
 for(const [table,expression] of Object.entries(tables)){
  const {rows}=await client.query(`SELECT ${expression} AS data FROM ${table} t ORDER BY (${expression})::text`);
  hash.update(table+JSON.stringify(rows));
 }
 return hash.digest('hex');
}
// Caller owns a transaction and pauses the application before using this repair.
export async function repairLongSiteTickets(client,snapshotId){
 await client.query('SELECT id FROM transfer_snapshots WHERE id=$1 FOR UPDATE',[snapshotId]);
 const {rows:positions}=await client.query("SELECT id,original_ticket,model FROM transferred_positions WHERE snapshot_id=$1 AND original_ticket>9999999999 ORDER BY id FOR UPDATE",[snapshotId]);
 if(positions.some(p=>p.model.siteLocalNew!==true))throw Error('Refusing to renumber a captured broker position');
 const mapping=[];
 for(const p of positions){
  const old=String(p.original_ticket),ticket=await nextCompactSiteTicket(client);
  const model={...p.model,originalTicket:ticket,raw:{...p.model.raw,id:ticket},view:{...p.model.view,id:ticket}};
  if('ticket' in model.raw)model.raw.ticket=ticket;
  if('ticket' in model.view)model.view.ticket=ticket;
  await client.query('UPDATE transferred_positions SET original_ticket=$1,model=$2 WHERE id=$3',[ticket,model,p.id]);
  for(const table of ['trades','deal_legs']){
   for(const column of ['ticket','position_id','order_ticket'])await client.query(`UPDATE ${table} SET ${column}=$1 WHERE ${column}=$2`,[ticket,old]);
  }
  await client.query('UPDATE position_overrides SET ticket=$1 WHERE ticket=$2',[ticket,old]);
  await client.query('UPDATE site_local_open_requests SET ticket=$1 WHERE snapshot_id=$2 AND ticket=$3',[ticket,snapshotId,old]);
  mapping.push({old,ticket});
 }
 return mapping;
}
