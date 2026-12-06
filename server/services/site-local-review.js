import {createSiteQuoteFeed} from './site-quote-feed.js';
import {weekendValuationTime} from './transfer-weekend-snapshot.js';
import {readSiteLocalLedger,closeSiteLocalPosition,openSiteLocalPosition,modifySiteLocalPosition,editSiteLocalAccount,editSiteLocalPosition,resetSiteLocalPositions} from './site-local-ledger.js';

export function createSiteLocalReview({pool,saved,positions,baseUrl,now=Date.now,fetchImpl=fetch,displayLogin=null}){
 if(displayLogin!==null&&!/^\d+$/.test(displayLogin))throw Error('Invalid displayed account number');
 const symbols=[...new Set(positions.map(p=>p.model.raw.symbol))];
 const conversions=[...new Set(positions.map(p=>p.model.valuation.conversionSymbol).filter(Boolean))];
 const feed=createSiteQuoteFeed({baseUrl,symbols,conversionSymbols:conversions,now,fetchImpl});
 async function tx(work){const c=await pool.connect();try{await c.query('BEGIN');const result=await work(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
 const status=(quotes,clock)=>({mode:'site-local',live:clock===null,marketClosed:clock!==null,quoteStatus:Object.values(quotes),valuedAt:new Date(clock??now()).toISOString(),brokerTradingRequests:0});
 async function readState(){
  const quotes=await feed.read({allowWeekendSnapshot:true});
  const clock=weekendValuationTime(quotes,new Set(symbols),now());
  const state=await tx(c=>readSiteLocalLedger(c,saved.id,quotes,{now:clock??now()}));
  return {...state,account:displayLogin?{...state.account,login:displayLogin}:state.account,quotes:[],source:status(quotes,clock)};
 }
 async function close(body,actor){
  if(!Number.isSafeInteger(body?.ticket)||body.ticket<=0)throw Object.assign(Error('Некорректный тикет'),{status:400});
  if(body.volume!=null)throw Object.assign(Error('Пока доступно только полное закрытие позиции'),{status:400});
  const {rows:[p]}=await pool.query('SELECT status FROM transferred_positions WHERE snapshot_id=$1 AND original_ticket=$2',[saved.id,body.ticket]);
  const quotes=p?.status==='closed'?{}:await feed.read();
  const result=await tx(c=>closeSiteLocalPosition(c,saved.id,body.ticket,quotes,actor,{now:now()}));
  return {ticket:body.ticket,price:Number(result.closure?.close_price??result.history.close_price),repeated:result.repeated};
 }
 async function open(body,actor){return tx(async c=>openSiteLocalPosition(c,saved.id,body,await feed.read(),actor,{now:now()}));}
 async function modify(ticket,body){return tx(async c=>modifySiteLocalPosition(c,saved.id,ticket,body,await feed.read(),{now:now()}));}
 // Evaluate protective levels only against current executable quotes. Weekend
 // display prices must NEVER trigger a close or fill a queued market order.
 async function evaluateStops(){
  let quotes;try{quotes=await feed.read();}catch{return {closed:0,quotesUnavailable:true};}
  const state=await tx(c=>readSiteLocalLedger(c,saved.id,quotes,{now:now()}));
  let closed=0;
  for(const p of state.positions){
   const hit=p.type==='buy'?(p.stopLoss>0&&p.currentPrice<=p.stopLoss)||(p.takeProfit>0&&p.currentPrice>=p.takeProfit):(p.stopLoss>0&&p.currentPrice>=p.stopLoss)||(p.takeProfit>0&&p.currentPrice<=p.takeProfit);
   if(hit){await tx(c=>closeSiteLocalPosition(c,saved.id,p.id,quotes,'site-stop',{now:now()}));closed++;}
  }
  return {closed};
 }
 async function administrative(fn){
  const quotes=await feed.read({allowWeekendSnapshot:true});
  const clock=weekendValuationTime(quotes,new Set(symbols),now());
  return tx(c=>fn(c,quotes,clock??now()));
 }
 const editAccount=(body,actor,reset=false)=>administrative((c,q,clock)=>editSiteLocalAccount(c,saved.id,body,actor,q,{now:clock,reset}));
 const editPosition=(ticket,body,actor,reset=false)=>administrative((c,q,clock)=>editSiteLocalPosition(c,saved.id,ticket,body,actor,q,{now:clock,reset}));
 const resetPositions=actor=>tx(c=>resetSiteLocalPositions(c,saved.id,actor));
 return {displayLogin,readState,close,open,modify,evaluateStops,editAccount,editPosition,resetPositions,candles:feed.candles,displayQuotes:feed.display};
}
