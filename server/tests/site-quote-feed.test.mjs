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
 assert.deepEqual(Object.keys(feed),['candles','display','read']);assert.equal(requests.length,2);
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

test('weekend prices are display-only and cannot execute local trades',async()=>{
 const feed=createSiteQuoteFeed({baseUrl:'http://127.0.0.1:8890/v1',symbols:['EURUSDrfd'],conversionSymbols:['USDRUBrfd'],now:()=>Date.parse('2026-11-28T08:56:00Z'),fetchImpl:async url=>({ok:true,json:async()=>({symbol:url.searchParams.get('symbol'),time:'2026.11.27T23:59:00Z',bid:80,ask:80.1})})});
 assert.ok((await feed.read({allowWeekendSnapshot:true})).EURUSDrfd);
 await assert.rejects(feed.read(),/Market is closed/);
});
test('charts read only historical prices with literal date colons',async()=>{
 const requests=[];
 const feed=createSiteQuoteFeed({baseUrl:'http://127.0.0.1:8890/v1',symbols:['EURUSDrfd'],now:()=>now,fetchImpl:async(url,options)=>{
  requests.push(url);assert.equal(options.method,'GET');assert.equal(url.pathname,'/v1/history/prices');assert.ok(!url.search.includes('%3A'));
  return {ok:true,json:async()=>({data:[{time:'2026.11.09T18:00:00',open:1.1,high:1.2,low:1,close:1.15}]})};
 }});
 const chart=await feed.candles({timeframe:'M1'});assert.equal(chart.bars.length,1);assert.equal(requests.length,1);
});


test('watch-list includes four symbols on weekends without enabling execution',async()=>{
 const paths=[];
 const feed=createSiteQuoteFeed({baseUrl:'http://127.0.0.1:8890/v1',symbols:['EURUSDrfd'],
  now:()=>Date.parse('2026-12-06T18:00:00Z'),fetchImpl:async url=>{
   paths.push(url.pathname);
   return {ok:true,json:async()=>({symbol:url.searchParams.get('symbol'),time:'2026.12.04T23:54:58Z',bid:1.08,ask:1.09})};
  }});
 const quotes=await feed.display();
 assert.deepEqual(quotes.map(q=>q.symbol),['EURUSDrfd','USDRUBrfd','XAUUSDrfd','GBPUSDrfd']);
 assert.ok(quotes.every(q=>q.bid===1.08&&q.ask===1.09));
 assert.ok(paths.every(p=>p==='/v1/quote'));
 await assert.rejects(feed.read(),/Market is closed/);
});
