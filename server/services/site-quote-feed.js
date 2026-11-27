import {normalizeQuote,toIso} from './mt5-bridge/normalize.js';
import {transferQuoteStatus} from './transfer-quote-policy.js';

// Deliberately exposes ONLY GET /quote, never account balances, orders, deals,
// broker deposits or any trading command. Private upstream is fixed at startup.
export function createSiteQuoteFeed({baseUrl,symbols,conversionSymbols=[],fetchImpl=fetch,now=Date.now}){
 const base=new URL(baseUrl);
 if(base.protocol!=='http:'||base.port!=='8890'||base.username||base.password||base.search||base.hash||!/^\/(v1\/?)?$/.test(base.pathname)||! /^(127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(base.hostname))throw Error('Private quote bridge required');
 const allowed=[...new Set([...symbols,...conversionSymbols])];
 if(!allowed.length||allowed.some(s=>!/^\w{1,30}$/.test(s)))throw Error('Invalid quote symbols');
 base.pathname='/v1/';let queue=Promise.resolve();
 const conversions=new Set(conversionSymbols);
 return Object.freeze({async read(){
  const work=queue.then(async()=>{
   const quotes={};
   for(const symbol of allowed){
    const url=new URL('quote',base);url.searchParams.set('symbol',symbol);
    const response=await fetchImpl(url,{method:'GET',signal:AbortSignal.timeout(10000),redirect:'error'});
    if(!response.ok)throw Error('Quote bridge HTTP '+response.status);
    const raw=await response.json();
    if(raw.symbol!==symbol||!Number.isFinite(Date.parse(toIso(raw.time))))throw Error('Invalid quote identity/time');
    const quote=normalizeQuote(raw);
    if(!Number.isFinite(quote.bid)||!Number.isFinite(quote.ask)||quote.bid<=0||quote.ask<quote.bid||!transferQuoteStatus(quote,{now:now(),conversion:conversions.has(symbol)}).usable)throw Error('Fresh executable quotes unavailable: '+symbol);
    quotes[symbol]=quote;
   }
   return quotes;
  });queue=work.catch(()=>{});return work;
 }});
}
