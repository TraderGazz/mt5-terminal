import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverOpeningDeals, buildPositionsFromDeals } from '../services/mt5-history-positions.js';
import { fetchCandleRange } from '../services/mt5-bridge/candle-range.js';

const close = {ticket:900,position_id:123,symbol:'EURUSDrfd',type:'DEAL_TYPE_SELL',entry:'DEAL_ENTRY_OUT',volume:1,price:1.2,time:1800000000,profit:50,swap:-3,commission:0};
test('restart: restores an old opening from unedited raw database history', async () => {
  assert.equal(buildPositionsFromDeals([close]).length,0);
  const restored = await recoverOpeningDeals([close],async(sql,args)=>{
    assert.deepEqual(args,[['123']]);
    assert.match(sql,/is_edited = FALSE/);
    return {rows:[{ticket:'800',position_id:'123',symbol:'EURUSDrfd',type:'buy',price:'1.1',time:'2026-01-28T00:01:07Z'}]};
  });
  const rows=buildPositionsFromDeals(restored);
  assert.equal(rows.length,1); assert.equal(rows[0].ticket,900);
  assert.equal(rows[0].type,'DEAL_TYPE_BUY'); assert.equal(rows[0].open_price,1.1);
  assert.equal(rows[0].profit,50); assert.equal(rows[0].swap,-3);
  assert.equal(rows[0].open_time,(Date.parse('2026-01-28T00:01:07Z')+10800000)/1000);
  assert.equal(restored.filter(d=>d.entry==='DEAL_ENTRY_OUT').length,1);
});
test('an opening already in the sync window needs no database lookup',async()=>{
  const rows=[close,{...close,ticket:800,type:'DEAL_TYPE_BUY',entry:'DEAL_ENTRY_IN'}];
  assert.equal(await recoverOpeningDeals(rows,()=>{throw Error('unnecessary query');}),rows);
});
test('no opening evidence means no invented closed position',async()=>{
  const rows=await recoverOpeningDeals([close],async()=>({rows:[]}));
  assert.deepEqual(buildPositionsFromDeals(rows),[]);
});
test('truncated M1 body splits, preserves boundaries once and returns newest bars',async()=>{
  const from=new Date(0),to=new Date(3600000);let calls=0;
  const result=await fetchCandleRange(async(a,b)=>{
    calls++; if(b-a>1800000)throw new TypeError('terminated');
    return {data:Array.from({length:4},(_,i)=>({time:a.getTime()/1000+i*600,close:1}))};
  },from,to,{timeframe:'M1',count:7});
  assert.equal(calls,3);assert.equal(result.data.length,7);
  assert.deepEqual(result.data.map(b=>b.time),[0,600,1200,1800,2400,3000,3600]);
});
test('never retries authentication errors or silently drops a failing half',async()=>{
  let calls=0;
  await assert.rejects(fetchCandleRange(async()=>{calls++;throw Error('HTTP 403');},new Date(0),new Date(3600000),{timeframe:'M1',count:100}),/403/);
  assert.equal(calls,1);
  await assert.rejects(fetchCandleRange(async(a,b)=>{if(b-a>1800000)throw Error('terminated');if(a.getTime()===0)throw Error('HTTP 500');return {data:[]};},new Date(0),new Date(3600000),{timeframe:'M1',count:100}),/500/);
});


test('PostgreSQL: persisted opening lookup excludes manual raw edits and is read-only', {skip:!process.env.TEST_DATABASE_URL}, async()=>{
  const {default:pg}=await import('pg');
  const db=new pg.Client({connectionString:process.env.TEST_DATABASE_URL});
  await db.connect();
  try {
    await db.query(`CREATE TEMP TABLE deal_legs(ticket bigint,position_id bigint,symbol text,type text,price numeric,time timestamptz,entry text,is_edited boolean)`);
    await db.query(`INSERT INTO deal_legs VALUES(800,123,'EURUSDrfd','buy',1.1,'2026-01-28T00:01:07Z','in',false),(801,124,'EURUSDrfd','buy',1.5,'2026-01-28T00:01:07Z','in',true)`);
    const recovered=await recoverOpeningDeals([close,{...close,ticket:901,position_id:124}],db.query.bind(db));
    const reconstructed=buildPositionsFromDeals(recovered);
    assert.equal(reconstructed.length,1);
    assert.equal(reconstructed[0].position_id,123);
    assert.equal(reconstructed[0].open_price,1.1);
    assert.equal((await db.query('SELECT count(*) FROM deal_legs')).rows[0].count,'2');
  } finally {await db.end();}
});
