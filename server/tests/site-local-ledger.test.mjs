import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {normalizePosition} from '../services/mt5-bridge/normalize.js';
import {prepareTransfer,importPreparedTransfer} from '../services/transfer-staging.js';
import {initializeSiteLocalLedger,readSiteLocalLedger,closeSiteLocalPosition} from '../services/site-local-ledger.js';

test('site-only PostgreSQL book: multiple concurrent closes, rollback, restart and stale quote safety',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const admin=new pg.Client({connectionString:process.env.TEST_DATABASE_URL});await admin.connect();
 const database='terminal_migration_test_site_int_'+process.pid+'_'+Date.now();
 await admin.query('CREATE DATABASE '+database);
 const url=new URL(process.env.TEST_DATABASE_URL);url.pathname='/'+database;
 const pool=new pg.Pool({connectionString:url.href,max:4});
 const now=Date.parse('2026-11-09T15:00:00Z');
 const raws=[123,124].map(ticket=>({ticket,symbol:'EURUSDrfd',type:0,volume:1,price_open:1.12,price_current:1.11,profit:-80000,swap:-500,commission:0,time:1793700000,sl:0,tp:0}));
 const views=raws.map(normalizePosition);
 const account={login:'branding',currency:'RUB',balance:1000000,equity:839000,margin:200000,freeMargin:639000,marginLevel:419.5,floatingProfit:-161000};
 const fx={symbol:'USDRUBrfd',bid:79.9,ask:80,time:new Date(now).toISOString()};
 const snapshot={version:1,completedAt:new Date(now).toISOString(),brokerAccount:{login:'old',currency:'RUB',equity:839000,margin:200000,margin_level:419.5},brokerPositions:{opened:raws},sitePositions:{positions:views},siteAccount:{account},settings:{position_overrides:[]},referenceQuotes:{USDRUBrfd:fx}};
 const specifications={EURUSDrfd:{calculation:'forex',contractSize:100000,referenceRate:79.95,accountCurrency:'RUB',profitCurrency:'USD',conversionSymbol:'USDRUBrfd'}};
 const quotes={EURUSDrfd:{symbol:'EURUSDrfd',bid:1.111,ask:1.1112,time:new Date(now).toISOString()},USDRUBrfd:fx};
 const tx=async work=>{const c=await pool.connect();try{await c.query('BEGIN');const result=await work(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
 try{
  for(const path of ['init.sql','migrations/017_transfer_staging.sql','migrations/019_site_local_ledger.sql'])await pool.query(await readFile(new URL('../../database/'+path,import.meta.url),'utf8'));
  const imported=await tx(c=>importPreparedTransfer(c,prepareTransfer(snapshot,'old','new',specifications),snapshot));
  const id=imported.id;
  await assert.rejects(tx(c=>initializeSiteLocalLedger(c,id,{'123':200000})),/complete margin/);
  await assert.rejects(tx(c=>initializeSiteLocalLedger(c,id,{'123':1,'124':1})),/match captured/);
  await tx(c=>initializeSiteLocalLedger(c,id,{'123':100000,'124':100000}));
  await tx(c=>initializeSiteLocalLedger(c,id,{'123':100000,'124':100000}));
  const initial=await tx(c=>readSiteLocalLedger(c,id,quotes,{now}));
  assert.equal(initial.positions.length,2);assert.equal(initial.account.balance,1000000);
  assert.equal(initial.source.brokerTradingRequests,0);
  await assert.rejects(tx(c=>closeSiteLocalPosition(c,id,123,quotes,'admin',{now:now+61000})),/quote/);
  await pool.query("ALTER TABLE trades ADD CONSTRAINT fail_local CHECK(source<>'site-local') NOT VALID");
  await assert.rejects(tx(c=>closeSiteLocalPosition(c,id,123,quotes,'admin',{now})),/fail_local/);
  assert.equal((await pool.query('SELECT count(*)::int n FROM transferred_position_closures')).rows[0].n,0);
  assert.equal((await tx(c=>readSiteLocalLedger(c,id,quotes,{now}))).positions.length,2);
  await pool.query('ALTER TABLE trades DROP CONSTRAINT fail_local');
  const results=await Promise.all([123,124,123].map(ticket=>tx(c=>closeSiteLocalPosition(c,id,ticket,quotes,'admin',{now}))));
  assert.equal(results.filter(r=>r.repeated).length,1);
  assert.equal((await pool.query('SELECT count(*)::int n FROM trades')).rows[0].n,2);
  const after=await tx(c=>readSiteLocalLedger(c,id,quotes,{now}));
  assert.equal(after.positions.length,0);
  assert.equal(after.account.balance,855000);
  assert.equal(after.account.equity,initial.account.equity);
  assert.equal(after.account.margin,0);
  assert.equal(after.account.freeMargin,initial.account.freeMargin+200000);
  assert.equal(after.account.floatingProfit,0);
  // Repeat after restart needs neither a market quote nor an upstream connection.
  const repeated=await tx(c=>closeSiteLocalPosition(c,id,124,{},'admin',{now:now+999999}));
  assert.equal(repeated.repeated,true);
  const restarted=await tx(c=>readSiteLocalLedger(c,id,{}, {now:now+999999}));
  assert.deepEqual(restarted.account,after.account);
  assert.equal((await pool.query('SELECT count(*)::int n FROM site_local_settlements')).rows[0].n,2);
 }finally{
  await pool.end();await admin.query('DROP DATABASE '+database);await admin.end();
 }
});
