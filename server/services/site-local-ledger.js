import {addMoney,roundMoney} from './money.js';
import {createSourceCompatibleValuation} from './transfer-source-valuation.js';
import {closeTransferredPosition} from './transfer-staging.js';

async function guard(client){
 const {rows:[db]}=await client.query('SELECT current_database() AS name');
 if(!/^terminal_migration_test_site_[a-z0-9_]+$/.test(db.name))throw Error('Site-local ledger requires an isolated site-test database');
}
export async function initializeSiteLocalLedger(client,snapshotId,allocations){
 await guard(client);
 const {rows:[saved]}=await client.query('SELECT * FROM transfer_snapshots WHERE id=$1 FOR UPDATE',[snapshotId]);
 if(!saved)throw Error('Snapshot absent');
 const {rows:positions}=await client.query('SELECT * FROM transferred_positions WHERE snapshot_id=$1',[snapshotId]);
 const keys=Object.keys(allocations||{});
 if(!positions.length||keys.length!==positions.length||positions.some(p=>p.status!=='open'||!Object.hasOwn(allocations,String(p.original_ticket))||!Number.isFinite(allocations[p.original_ticket])||allocations[p.original_ticket]<0))throw Error('Explicit complete margin allocation required');
 const rawMargin=Number(saved.payload.brokerAccount.margin);
 if(!Number.isFinite(rawMargin)||rawMargin<0||addMoney(...Object.values(allocations))!==roundMoney(rawMargin))throw Error('Margin allocation must match captured broker margin');
 const result=await client.query('INSERT INTO site_local_sessions(snapshot_id,margin_allocations) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING snapshot_id',[snapshotId,allocations]);
 if(!result.rowCount){const {rows:[old]}=await client.query('SELECT margin_allocations FROM site_local_sessions WHERE snapshot_id=$1',[snapshotId]);if(keys.some(k=>old.margin_allocations[k]!==allocations[k]))throw Error('Existing margin allocation is immutable');}
}

// Valuation is local. There is no broker account/order/history dependency here.
async function load(client,snapshotId,lock=false){
 const {rows:[saved]}=await client.query('SELECT * FROM transfer_snapshots WHERE id=$1'+(lock?' FOR UPDATE':''),[snapshotId]);
 const {rows:[session]}=await client.query('SELECT * FROM site_local_sessions WHERE snapshot_id=$1',[snapshotId]);
 if(!saved||!session)throw Error('Site-local session absent');
 const {rows:positions}=await client.query('SELECT * FROM transferred_positions WHERE snapshot_id=$1 ORDER BY original_ticket',[snapshotId]);
 const {rows:settlements}=await client.query('SELECT * FROM site_local_settlements WHERE snapshot_id=$1',[snapshotId]);
 return {saved,session,positions,settlements};
}
function project(book,quotes,now){
 const {saved,positions,settlements}=book;
 const baseline=saved.account_view;
 const closed=new Map(settlements.map(s=>[String(s.position_id),s]));
 const views=[];let delta=0,brokerDelta=0,realized=0,released=0;
 for(const position of positions){
  const event=closed.get(String(position.id));
  if(position.status==='closed'){
   if(!event)throw Error('Incomplete local settlement');
   delta=addMoney(delta,event.account_delta);brokerDelta=addMoney(brokerDelta,event.broker_delta);
   released=addMoney(released,event.margin_released);continue;
  }
  if(event)throw Error('Unexpected local settlement');
  const value=createSourceCompatibleValuation(saved,[position]);
  if(!value)throw Error('Source-compatible valuation required');
  const valued=value(quotes,{now});views.push(...valued.positions);
  delta=addMoney(delta,valued.accountDelta);brokerDelta=addMoney(brokerDelta,valued.brokerProfitDelta);
 }
 const rawMargin=Number(saved.payload.brokerAccount.margin);
 const rawEquity=Number(saved.payload.brokerAccount.equity);
 const rawLevel=Number(saved.payload.brokerAccount.margin_level);
 const margin=addMoney(baseline.margin,-released);
 realized=addMoney(...settlements.map(s=>Number(s.total)));
 const effectiveRawMargin=addMoney(rawMargin,-released);
 const level=effectiveRawMargin>0?roundMoney((rawEquity+brokerDelta)/effectiveRawMargin*100+baseline.marginLevel-rawLevel):0;
 return {positions:views,account:{...baseline,balance:addMoney(baseline.balance,realized),equity:addMoney(baseline.equity,delta),
  floatingProfit:addMoney(baseline.floatingProfit,delta,-realized),margin,freeMargin:addMoney(baseline.freeMargin,delta,released),marginLevel:level},
  source:{mode:'site-local',brokerTradingRequests:0}};
}
async function completedBook(client,snapshotId,lock=false){
 const book=await load(client,snapshotId,lock);
 if(book.settlements.length){
  const {rows}=await client.query('SELECT position_id,total FROM transferred_position_closures WHERE position_id=ANY($1::bigint[])',[book.settlements.map(s=>s.position_id)]);
  const totals=new Map(rows.map(r=>[String(r.position_id),r.total]));
  for(const s of book.settlements){if(!totals.has(String(s.position_id)))throw Error('Closure absent');s.total=totals.get(String(s.position_id));}
 }
 return book;
}
export async function readSiteLocalLedger(client,snapshotId,quotes,{now=Date.now()}={}){
 await guard(client);return project(await completedBook(client,snapshotId),quotes,now);
}
// Caller owns the transaction. Snapshot lock serializes settlements of DIFFERENT
// positions too, so account/history cannot lose a concurrent close.
export async function closeSiteLocalPosition(client,snapshotId,ticket,quotes,actor,{now=Date.now()}={}){
 await guard(client);
 if(!actor||!Number.isSafeInteger(ticket)||ticket<=0)throw Error('Valid ticket and actor required');
 const book=await completedBook(client,snapshotId,true);
 const position=book.positions.find(p=>String(p.original_ticket)===String(ticket));
 if(!position)throw Error('Position absent');
 const prior=book.settlements.find(s=>String(s.position_id)===String(position.id));
 if(prior){const {rows:[history]}=await client.query('SELECT * FROM trades WHERE ticket=$1',[prior.history_ticket]);if(!history)throw Error('History absent');return {history,repeated:true};}
 const value=createSourceCompatibleValuation(book.saved,[position]);
 if(!value)throw Error('Source-compatible valuation required');
 const valued=value(quotes,{now});const displayed=valued.positions[0];
 const closure=await closeTransferredPosition(client,position.id,quotes,actor,{now,valuePosition:()=>displayed});
 const historyTicket=(-7000000000000000n-BigInt(position.id)).toString();
 if(!Number.isSafeInteger(Number(historyTicket)))throw Error('History ticket outside safe range');
 const p=position.model.view;
 const {rows:[history]}=await client.query(`INSERT INTO trades(ticket,position_id,symbol,type,deal_type,volume,open_price,close_price,profit,swap,commission,open_time,close_time,is_edited,source,count_in_balance)
 VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10,$11,$12,TRUE,'site-local',FALSE) RETURNING *`,
 [historyTicket,ticket,p.symbol,p.type,p.volume,p.openPrice,closure.close_price,closure.profit,closure.swap,closure.commission,p.openTime,closure.closed_at]);
 await client.query(`INSERT INTO site_local_settlements(position_id,snapshot_id,account_delta,broker_delta,margin_released,history_ticket) VALUES($1,$2,$3,$4,$5,$6)`,
 [position.id,snapshotId,valued.accountDelta,valued.brokerProfitDelta,book.session.margin_allocations[ticket],historyTicket]);
 return {closure,history,repeated:false};
}
