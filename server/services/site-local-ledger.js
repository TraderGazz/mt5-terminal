import {applyPositionOverride,buildPositionOverride} from './position-view.js';
import {addMoney,roundMoney} from './money.js';
import {createSourceCompatibleValuation} from './transfer-source-valuation.js';
import {valueTransferredPosition} from './transfer-staging.js';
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
 const result=await client.query(`INSERT INTO site_local_sessions(snapshot_id,margin_allocations,history_reference) SELECT $1,$2,(SELECT COALESCE(SUM(profit+swap+commission),0) FROM trades WHERE ticket<0 AND count_in_balance AND deal_type IN ('buy','sell','balance','withdrawal'))+(SELECT COALESCE(SUM(delta),0) FROM closed_trade_edits) ON CONFLICT DO NOTHING RETURNING snapshot_id`,[snapshotId,allocations]);
 if(!result.rowCount){const {rows:[old]}=await client.query('SELECT margin_allocations FROM site_local_sessions WHERE snapshot_id=$1',[snapshotId]);if(keys.some(k=>old.margin_allocations[k]!==allocations[k]))throw Error('Existing margin allocation is immutable');}
}

// Valuation is local. There is no broker account/order/history dependency here.
async function load(client,snapshotId,lock=false){
 const {rows:[saved]}=await client.query('SELECT * FROM transfer_snapshots WHERE id=$1'+(lock?' FOR UPDATE':' FOR SHARE'),[snapshotId]);
 const {rows:[session]}=await client.query('SELECT * FROM site_local_sessions WHERE snapshot_id=$1',[snapshotId]);
 if(!saved||!session)throw Error('Site-local session absent');
 const {rows:positions}=await client.query('SELECT * FROM transferred_positions WHERE snapshot_id=$1 ORDER BY original_ticket',[snapshotId]);
 const {rows:settlements}=await client.query('SELECT * FROM site_local_settlements WHERE snapshot_id=$1',[snapshotId]);
 const {rows:[history]}=await client.query(`SELECT (
  SELECT COALESCE(SUM(profit+swap+commission),0) FROM trades
  WHERE ticket<0 AND count_in_balance AND deal_type IN ('buy','sell','balance','withdrawal')
 )+(SELECT COALESCE(SUM(delta),0) FROM closed_trade_edits) AS total`);
 const historyDelta=session.history_reference==null?0:addMoney(Number(history.total),-Number(session.history_reference));
 return {saved,session,positions,settlements,historyDelta};
}
function project(book,quotes,now){
 const {saved,positions,settlements}=book;
 const baseline=saved.account_view;
 const closed=new Map(settlements.map(s=>[String(s.position_id),s]));
 const views=[];let delta=0,brokerDelta=0,realized=0,released=0,reserved=0;
 for(const position of positions){
  const event=closed.get(String(position.id));
  if(position.status==='closed'){
   if(!event)throw Error('Incomplete local settlement');
   delta=addMoney(delta,event.account_delta);brokerDelta=addMoney(brokerDelta,event.broker_delta);
   released=addMoney(released,event.margin_released);continue;
  }
  if(event)throw Error('Unexpected local settlement');
  const valued=valueLocalPosition(saved,position,quotes,now);views.push(...valued.positions);
  if(position.model.siteLocalNew)reserved=addMoney(reserved,position.model.localMargin);
  delta=addMoney(delta,valued.accountDelta);brokerDelta=addMoney(brokerDelta,valued.brokerProfitDelta);
 }
 const rawMargin=Number(saved.payload.brokerAccount.margin);
 const rawEquity=Number(saved.payload.brokerAccount.equity);
 const rawLevel=Number(saved.payload.brokerAccount.margin_level);
 const margin=addMoney(baseline.margin,-released,reserved);
 realized=addMoney(...settlements.map(s=>Number(s.total)));
 const effectiveRawMargin=addMoney(rawMargin,-released,reserved);
 const level=effectiveRawMargin>0?roundMoney((rawEquity+brokerDelta)/effectiveRawMargin*100+baseline.marginLevel-rawLevel):0;
 const offsets=book.session.admin_offsets||{};
 const historyDelta=book.historyDelta||0;
 return {positions:views,account:{...baseline,balance:addMoney(baseline.balance,realized,offsets.balance||0,historyDelta),equity:addMoney(baseline.equity,delta,offsets.equity||0,historyDelta),
  floatingProfit:addMoney(baseline.floatingProfit,delta,-realized),margin:addMoney(margin,offsets.margin||0),freeMargin:addMoney(baseline.freeMargin,delta,released,-reserved,offsets.freeMargin||0,historyDelta),marginLevel:addMoney(level,offsets.marginLevel||0)},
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
 if(prior){
  const {rows:[history]}=await client.query('SELECT * FROM trades WHERE ticket=$1',[prior.history_ticket]);
  if(history)return {history,repeated:true};
  const {rows:[closure]}=await client.query('SELECT * FROM transferred_position_closures WHERE position_id=$1',[position.id]);
  if(!closure)throw Error('Closure absent');
  return {closure,history:{close_price:closure.close_price},repeated:true};
 }
 const valued=valueLocalPosition(book.saved,position,quotes,now);const displayed=valued.positions[0];
 const closure=await closeTransferredPosition(client,position.id,quotes,actor,{now,valuePosition:()=>displayed});
 const historyTicket=(-7000000000000000n-BigInt(position.id)).toString();
 if(!Number.isSafeInteger(Number(historyTicket)))throw Error('History ticket outside safe range');
 const p=displayed;
 const {rows:[history]}=await client.query(`INSERT INTO trades(ticket,position_id,symbol,type,deal_type,volume,open_price,close_price,profit,swap,commission,open_time,close_time,stop_loss,take_profit,is_edited,source,count_in_balance)
 VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,TRUE,'site-local',FALSE) RETURNING *`,
 [historyTicket,ticket,p.symbol,p.type,p.volume,p.openPrice,closure.close_price,closure.profit,closure.swap,closure.commission,p.openTime,closure.closed_at,p.stopLoss,p.takeProfit]);
 await client.query(`INSERT INTO deal_legs(ticket,position_id,symbol,type,entry,deal_type,volume,price,profit,swap,commission,time,stop_loss,take_profit,is_edited)
 VALUES($1,$2,$3,$4,'out',$4,$5,$6,$7,$8,$9,$10,$11,$12,TRUE)`,
 [historyTicket,ticket,p.symbol,p.type==='buy'?'sell':'buy',p.volume,closure.close_price,closure.profit,closure.swap,closure.commission,closure.closed_at,p.stopLoss,p.takeProfit]);
 await client.query(`INSERT INTO site_local_settlements(position_id,snapshot_id,account_delta,broker_delta,margin_released,history_ticket) VALUES($1,$2,$3,$4,$5,$6)`,
 [position.id,snapshotId,valued.accountDelta,valued.brokerProfitDelta,position.model.siteLocalNew?0:book.session.margin_allocations[ticket],historyTicket]);
 return {closure,history,repeated:false};
}

function originalLocalValue(saved,position,quotes,now){
 if(position.model.siteLocalNew){
  const view=valueTransferredPosition(position.model,quotes,{now});
  const total=addMoney(view.profit,view.swap,view.commission);
  return {positions:[view],accountDelta:total,brokerProfitDelta:total};
 }
 const value=createSourceCompatibleValuation(saved,[position]);
 if(!value)throw Error('Source-compatible valuation required');
 return value(quotes,{now});
}
function valueLocalPosition(saved,position,quotes,now){
 const value=originalLocalValue(saved,position,quotes,now);
 if(!position.model.siteAdminOverride)return value;
 const before=value.positions[0],after=applyPositionOverride(before,position.model.siteAdminOverride);
 const delta=addMoney(after.profit,-before.profit,after.swap,-before.swap);
 return {...value,positions:[after],accountDelta:addMoney(value.accountDelta,delta)};
}
function levels(type,price,stopLoss,takeProfit){
 for(const n of [stopLoss,takeProfit])if(typeof n!=='number'||!Number.isFinite(n)||n<0)throw Error('Invalid SL/TP');
 if(stopLoss&&(type==='buy'?stopLoss>=price:stopLoss<=price))throw Error('Stop loss is on the wrong side');
 if(takeProfit&&(type==='buy'?takeProfit<=price:takeProfit>=price))throw Error('Take profit is on the wrong side');
}
export async function openSiteLocalPosition(client,snapshotId,body,quotes,actor,{now=Date.now()}={}){
 await guard(client);
 if(!actor||!['buy','sell'].includes(body?.type)||!Number.isFinite(body.volume)||body.volume<=0||body.volume>100||Math.abs(body.volume*100-Math.round(body.volume*100))>1e-8)throw Error('Invalid side or volume');
 if(!/^[a-zA-Z0-9_-]{8,100}$/.test(body.clientRequestId||''))throw Error('Opening request ID required');
 const book=await completedBook(client,snapshotId,true);
 const {rows:[prior]}=await client.query('SELECT ticket FROM site_local_open_requests WHERE snapshot_id=$1 AND actor=$2 AND request_key=$3',[snapshotId,String(actor),body.clientRequestId]);
 if(prior)return {order:Number(prior.ticket),repeated:true};
 const template=book.positions.find(p=>p.model.raw.symbol==='EURUSDrfd');
 if(!template)throw Error('Supported EURUSDrfd contract absent');
 if(body.symbol&&body.symbol!=='EURUSDrfd')throw Error('Unsupported symbol');
 // Validates executable quotes even if every original position is already closed.
 valueTransferredPosition(template.model,quotes,{now});
 const quote=quotes.EURUSDrfd,fx=quotes.USDRUBrfd;
 const price=body.type==='buy'?quote.ask:quote.bid;
 const current=body.type==='buy'?quote.bid:quote.ask;
 const sl=body.stopLoss??0,tp=body.takeProfit??0;levels(body.type,current,sl,tp);
 const contract=template.model.valuation.units/template.model.raw.volume;
 const leverage=Number(book.saved.account_view.leverage);
 if(!Number.isFinite(leverage)||leverage<=0)throw Error('Captured leverage required');
 const units=body.volume*contract;
 const margin=roundMoney(units*price*fx.ask/leverage);
 const state=project(book,quotes,now);
 if(margin>state.account.freeMargin)throw Error('Insufficient free margin');
 const {rows:[seq]}=await client.query("SELECT nextval('site_local_ticket_seq') AS ticket");
 const ticket=Number(seq.ticket);
 if(!Number.isSafeInteger(ticket))throw Error('Ticket outside safe range');
 const direction=body.type==='buy'?1:-1;
 const profit=roundMoney(direction*(current-price)*units*fx.ask);
 const view={id:ticket,symbol:'EURUSDrfd',type:body.type,volume:body.volume,openPrice:price,currentPrice:current,profit,swap:0,commission:0,stopLoss:sl,takeProfit:tp,openTime:new Date(now).toISOString()};
 const model={originalTicket:ticket,raw:{...view},view,siteLocalNew:true,localMargin:margin,valuation:{...template.model.valuation,units,direction,referenceRate:(fx.bid+fx.ask)/2,anchorGross:direction*(current-price)*units*(fx.bid+fx.ask)/2}};
 await client.query('INSERT INTO transferred_positions(snapshot_id,original_ticket,model) VALUES($1,$2,$3)',[snapshotId,ticket,model]);
 await client.query(`INSERT INTO deal_legs(ticket,position_id,symbol,type,entry,deal_type,volume,price,profit,swap,commission,time,stop_loss,take_profit,is_edited)
 VALUES($1,$1,$2,$3,'in',$3,$4,$5,0,0,0,$6,$7,$8,TRUE)`,[ticket,view.symbol,view.type,view.volume,price,view.openTime,sl,tp]);
 await client.query('INSERT INTO site_local_open_requests(snapshot_id,actor,request_key,ticket) VALUES($1,$2,$3,$4)',[snapshotId,String(actor),body.clientRequestId,ticket]);
 return {order:ticket,price,volume:body.volume,repeated:false};
}
export async function modifySiteLocalPosition(client,snapshotId,ticket,body,quotes,{now=Date.now()}={}){
 await guard(client);const book=await completedBook(client,snapshotId,true);
 const position=book.positions.find(p=>String(p.original_ticket)===String(ticket)&&p.status==='open');
 if(!position)throw Error('Open position absent');
 const view=valueLocalPosition(book.saved,position,quotes,now).positions[0];
 const sl=body.stopLoss??view.stopLoss,tp=body.takeProfit??view.takeProfit;levels(view.type,view.currentPrice,sl,tp);
 const model=position.model;model.raw={...model.raw,stopLoss:sl,takeProfit:tp};model.view={...model.view,stopLoss:sl,takeProfit:tp};
 await client.query('UPDATE transferred_positions SET model=$1 WHERE id=$2',[model,position.id]);
 return {ticket,sl,tp};
}


// Administrative changes never use account balances or orders from the broker.
// The snapshot row lock serializes changes with opening/closing local positions.
export async function editSiteLocalAccount(client,snapshotId,patch,actor,quotes,{now=Date.now(),reset=false}={}){
 await guard(client);const book=await completedBook(client,snapshotId,true);
 const current=project(book,quotes,now).account;
 const before=book.session.admin_offsets||{},offsets=reset?{}:{...before};
 const fields={balance:'balance',equity:'equity',margin:'margin',free_margin:'freeMargin',margin_level:'marginLevel'};
 let changed=reset;
 if(!reset)for(const [input,key] of Object.entries(fields)){
  if(patch?.[input]===undefined)continue;
  const target=patch[input];
  if(typeof target!=='number'||!Number.isFinite(target)||Math.abs(target)>999999999999)throw Object.assign(Error('Некорректное значение '+input),{status:400});
  offsets[key]=addMoney(before[key]||0,target,-current[key]);changed=true;
 }
 if(!changed)throw Object.assign(Error('Нет полей для изменения'),{status:400});
 await client.query('UPDATE site_local_sessions SET admin_offsets=$1 WHERE snapshot_id=$2',[offsets,snapshotId]);
 await client.query('INSERT INTO site_local_admin_audit(snapshot_id,actor,action,before_data,after_data) VALUES($1,$2,$3,$4,$5)',[snapshotId,String(actor),reset?'reset-account':'edit-account',before,offsets]);
 book.session.admin_offsets=offsets;
 return project(book,quotes,now).account;
}
export async function editSiteLocalPosition(client,snapshotId,ticket,patch,actor,quotes,{now=Date.now(),reset=false}={}){
 await guard(client);const book=await completedBook(client,snapshotId,true);
 const p=book.positions.find(p=>String(p.original_ticket)===String(ticket)&&p.status==='open');
 if(!p)throw Object.assign(Error('Открытая позиция не найдена'),{status:404});
 const model=p.model,prior=model.siteAdminOverride||{};
 if(reset)delete model.siteAdminOverride;
 else{
  if(!['openPrice','profit','swap','volume'].some(k=>patch?.[k]!==undefined))throw Object.assign(Error('Нет полей для изменения'),{status:400});
  const raw=originalLocalValue(book.saved,p,quotes,now).positions[0];
  try{model.siteAdminOverride=buildPositionOverride(raw,prior,patch);}catch(e){throw Object.assign(e,{status:400});}
  if(model.siteAdminOverride.openPriceOverride!=null&&model.siteAdminOverride.openPriceOverride<=0)throw Object.assign(Error('Цена должна быть положительной'),{status:400});
 }
 await client.query('UPDATE transferred_positions SET model=$1 WHERE id=$2',[model,p.id]);
 await client.query('INSERT INTO site_local_admin_audit(snapshot_id,actor,action,before_data,after_data) VALUES($1,$2,$3,$4,$5)',[snapshotId,String(actor),reset?'reset-position':'edit-position',{ticket,override:prior},{ticket,override:model.siteAdminOverride||{}}]);
 return {ticket,...(model.siteAdminOverride||{}),cleared:reset};
}

export async function resetSiteLocalPositions(client,snapshotId,actor){
 await guard(client);const book=await completedBook(client,snapshotId,true);let cleared=0;
 for(const p of book.positions){
  if(p.status!=='open'||!p.model.siteAdminOverride)continue;
  const before=p.model.siteAdminOverride;delete p.model.siteAdminOverride;
  await client.query('UPDATE transferred_positions SET model=$1 WHERE id=$2',[p.model,p.id]);
  await client.query('INSERT INTO site_local_admin_audit(snapshot_id,actor,action,before_data,after_data) VALUES($1,$2,$3,$4,$5)',[snapshotId,String(actor),'reset-position',{ticket:p.original_ticket,override:before},{ticket:p.original_ticket,override:{}}]);cleared++;
 }
 return {cleared};
}
