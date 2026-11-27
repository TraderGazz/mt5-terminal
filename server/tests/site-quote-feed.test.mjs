import test from 'node:test';
import assert from 'node:assert/strict';
import {createSiteQuoteFeed} from '../services/site-quote-feed.js';
const now=Date.parse('2026-11-09T15:00:00Z');
test('quote-only transport cannot read broker accounts, positions or deals',async()=>{
 const requests=[];
 const feed=createSiteQuoteFeed({baseUrl:'http://127.0.0.1:8890/v1',symbols:['EURUSDrfd'],conversionSymbols:['USDRUBrfd'],now:()=>now,fetchImpl:async(url,options)=>{
  requests.push({path:url.pathname,method:options.method,symbol:url.searchParams.get('symbol')});
  return {ok:true,json:async()=>({symbol:url.searchParams.get('symbol'),time:'2026.11.09T18:00:00Z',bid:80,ask:80.1})};
 }});
 const quotes=await feed.read();assert.deepEqual(Object.keys(quotes),['EURUSDrfd','USDRUBrfd']);
 assert.deepEqual(Object.keys(feed),['read']);assert.equal(requests.length,2);
 assert.ok(requests.every(r=>r.path==='/v1/quote'&&r.method==='GET'));
});
test('reject invalid targets, symbol substitution, stale quotes and inverted spread',async()=>{
 const config={baseUrl:'http://127.0.0.1:8890/v1',symbols:['EURUSDrfd'],now:()=>now};
 for(const baseUrl of ['https://example.com/v1','http://127.0.0.1:8890/v1/order','http://user:pass@127.0.0.1:8890/v1'])assert.throws(()=>createSiteQuoteFeed({...config,baseUrl}));
 for(const raw of [
  {symbol:'OTHER',time:'2026.11.09T18:00:00Z',bid:1,ask:2},
  {symbol:'EURUSDrfd',time:'2026.11.09T17:00:00Z',bid:1,ask:2},
  {symbol:'EURUSDrfd',time:'2026.11.09T18:00:00Z',bid:2,ask:1},
 ])await assert.rejects(createSiteQuoteFeed({...config,fetchImpl:async()=>({ok:true,json:async()=>raw})}).read());
});
