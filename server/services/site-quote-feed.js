import {weekendValuationTime} from './transfer-weekend-snapshot.js';
import {fetchCandleRange} from './mt5-bridge/candle-range.js';
import {normalizeQuote,normalizeCandle,toIso} from './mt5-bridge/normalize.js';
import {transferQuoteStatus} from './transfer-quote-policy.js';

// Deliberately exposes ONLY GET /quote, never account balances, orders, deals,
// broker deposits or any trading command. Private upstream is fixed at startup.
export function createSiteQuoteFeed({baseUrl,symbols,conversionSymbols=[],displaySymbols=['EURUSDrfd','USDRUBrfd','XAUUSDrfd','GBPUSDrfd'],fetchImpl=fetch,now=Date.now}){
 const base=new URL(baseUrl);
 if(base.protocol!=='http:'||base.port!=='8890'||base.username||base.password||base.search||base.hash||!/^\/(v1\/?)?$/.test(base.pathname)||! /^(127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(base.hostname))throw Error('Private quote bridge required');
 const allowed=[...new Set([...symbols,...conversionSymbols])];
 if(!allowed.length||allowed.some(s=>!/^\w{1,30}$/.test(s)))throw Error('Invalid quote symbols');
 base.pathname='/v1/';let queue=Promise.resolve();
 const conversions=new Set(conversionSymbols);
 const listed=[...new Set(displaySymbols)];
 if(!listed.length||listed.some(s=>!/^\w{1,30}$/.test(s)))throw Error('Invalid display symbols');
 // Display quotes have their own route and are never input to ledger valuation.
 async function display(){
  const task=queue.then(async()=>{
   const quotes=[];
   for(const symbol of listed){
    const url=new URL('quote',base);url.searchParams.set('symbol',symbol);
    try{
     const response=await fetchImpl(url,{method:'GET',signal:AbortSignal.timeout(10000),redirect:'error'});
     if(!response.ok)continue;
     const raw=await response.json();
     if(raw.symbol!==symbol||!Number.isFinite(Date.parse(toIso(raw.time))))continue;
     const quote=normalizeQuote(raw);
     if(Number.isFinite(quote.bid)&&Number.isFinite(quote.ask)&&quote.bid>0&&quote.ask>=quote.bid)quotes.push(quote);
    }catch{}
   }
   if(!quotes.length)throw Object.assign(Error('Display quotes unavailable'),{status:503});
   return quotes;
  });queue=task.catch(()=>{});return task;
 }
 const chartSymbols=new Set([...allowed,'GBPUSDrfd','USDCHFrfd','USDJPYrfd','AUDUSDrfd','NZDUSDrfd','USDCNHrfd']);
 async function candles({symbol=symbols[0],timeframe='M5',count=360,to}={}){
  const minutes={M1:1,M5:5,M15:15,M30:30,H1:60,H4:240,D1:1440,W1:10080,MN1:44640};
  if(!chartSymbols.has(symbol)||!Object.hasOwn(minutes,timeframe)||!Number.isInteger(count)||count<1||count>1000)throw Object.assign(Error('Invalid candle request'),{status:400});
  const end=to?new Date(to):new Date(now());if(!Number.isFinite(end.getTime()))throw Object.assign(Error('Invalid chart time'),{status:400});
  const days=Math.min(Math.ceil(count*minutes[timeframe]/1440*1.5)+1,timeframe==='MN1'?20000:timeframe==='W1'?4000:550);
  const start=new Date(end.getTime()-days*86400000);
  const task=queue.then(async()=>{
   const fetchRange=async(a,b)=>{
    const fmt=d=>new Date(d.getTime()+10800000).toISOString().slice(0,19);
    const url=new URL('history/prices',base);
    url.search=new URLSearchParams({symbol,time_frame:timeframe,from_date:fmt(a),to_date:fmt(b)}).toString().replace(/%3A/gi,':');
    const response=await fetchImpl(url,{method:'GET',signal:AbortSignal.timeout(20000),redirect:'error'});
    if(!response.ok)throw Error('Chart HTTP '+response.status);
    return response.json();
   };
   let raw;
   try{raw=await fetchCandleRange(fetchRange,start,end,{timeframe,count});}
   catch(e){if(!/HTTP 500/.test(e.message))throw e;await new Promise(r=>setTimeout(r,1000));raw=await fetchCandleRange(fetchRange,start,end,{timeframe,count});}
   const rows=Array.isArray(raw)?raw:raw.data||raw.bars;
   if(!Array.isArray(rows))throw Error('Invalid candle response');
   const bars=rows.map(normalizeCandle);
   if(bars.some(b=>!Number.isFinite(b.time)||b.time<=0||!['open','high','low','close'].every(k=>Number.isFinite(b[k])&&b[k]>0)||b.high<Math.max(b.open,b.close,b.low)||b.low>Math.min(b.open,b.close,b.high)))throw Error('Invalid OHLC');
   return {symbol,timeframe,bars:bars.sort((a,b)=>a.time-b.time).slice(-count)};
  });queue=task.catch(()=>{});return task;
 }
 return Object.freeze({candles,display,async read({allowWeekendSnapshot=false}={}){
  const work=queue.then(async()=>{
   const day=new Date(now()+10800000).getUTCDay();
   if(!allowWeekendSnapshot&&(day===0||day===6))throw Object.assign(Error('Market is closed'),{status:503});
   const quotes={};
   for(const symbol of allowed){
    const url=new URL('quote',base);url.searchParams.set('symbol',symbol);
    const response=await fetchImpl(url,{method:'GET',signal:AbortSignal.timeout(10000),redirect:'error'});
    if(!response.ok)throw Error('Quote bridge HTTP '+response.status);
    const raw=await response.json();
    if(raw.symbol!==symbol||!Number.isFinite(Date.parse(toIso(raw.time))))throw Error('Invalid quote identity/time');
    const quote=normalizeQuote(raw);
    if(!Number.isFinite(quote.bid)||!Number.isFinite(quote.ask)||quote.bid<=0||quote.ask<quote.bid)throw Error('Fresh executable quotes unavailable: '+symbol);
    quotes[symbol]=quote;
   }
   const clock=allowWeekendSnapshot?weekendValuationTime(quotes,new Set(symbols),now()):null;
   if(allowWeekendSnapshot&&(day===0||day===6)&&clock===null)throw Error('Valid Friday snapshot unavailable');
   for(const [symbol,quote] of Object.entries(quotes))if(!transferQuoteStatus(quote,{now:clock??now(),conversion:conversions.has(symbol)}).usable)throw Error('Fresh executable quotes unavailable: '+symbol);
   return quotes;
  });queue=work.catch(()=>{});return work;
 }});
}
