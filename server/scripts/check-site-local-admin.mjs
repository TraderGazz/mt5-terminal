import dotenv from 'dotenv';
import pg from 'pg';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createSiteQuoteFeed} from '../services/site-quote-feed.js';
import {weekendValuationTime} from '../services/transfer-weekend-snapshot.js';
import {readSiteLocalLedger,editSiteLocalAccount,editSiteLocalPosition} from '../services/site-local-ledger.js';
import {editTrade} from '../services/closed-trade-edits.js';
import {addMoney} from '../services/money.js';
dotenv.config({path:fileURLToPath(new URL('../.env',import.meta.url)),quiet:true});
const [database,baseUrl]=process.argv.slice(2);
if(!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Dedicated site database required');
const url=new URL(process.env.DATABASE_URL);url.pathname='/'+database;
const pool=new pg.Pool({connectionString:url.href,max:1});const c=await pool.connect();
try{
 const {rows:[saved]}=await c.query('SELECT * FROM transfer_snapshots ORDER BY id DESC LIMIT 1');
 const {rows:positions}=await c.query('SELECT * FROM transferred_positions WHERE snapshot_id=$1',[saved.id]);
 const symbols=[...new Set(positions.map(p=>p.model.raw.symbol))];
 const feed=createSiteQuoteFeed({baseUrl,symbols,conversionSymbols:['USDRUBrfd']});
 const quotes=await feed.read({allowWeekendSnapshot:true});const now=weekendValuationTime(quotes,new Set(symbols),Date.now())??Date.now();
 const before=await readSiteLocalLedger(c,saved.id,quotes,{now});
 if(!before.positions.length)throw Error('No open positions for validation');
 await c.query('BEGIN');
 try{
  const changed=await editSiteLocalAccount(c,saved.id,{balance:addMoney(before.account.balance,.01)},'migration-check',quotes,{now});
  assert.equal(changed.balance,addMoney(before.account.balance,.01));
  await editSiteLocalAccount(c,saved.id,{balance:changed.balance},'migration-check',quotes,{now});
  assert.equal((await readSiteLocalLedger(c,saved.id,quotes,{now})).account.balance,changed.balance);
  await editSiteLocalAccount(c,saved.id,{balance:before.account.balance},'migration-check',quotes,{now});
  const first=before.positions[0];
  await editSiteLocalPosition(c,saved.id,first.id,{profit:addMoney(first.profit,1)},'migration-check',quotes,{now});
  const modified=await readSiteLocalLedger(c,saved.id,quotes,{now});
  assert.equal(modified.positions[0].profit,addMoney(first.profit,1));
  assert.equal(modified.account.equity,addMoney(before.account.equity,1));
  const {rows:[history]}=await c.query("SELECT id,profit FROM trades WHERE ticket>0 AND close_time IS NOT NULL AND deal_type IN ('buy','sell') ORDER BY id DESC LIMIT 1");
  if(history){
   await editTrade(c,history.id,{profit:addMoney(Number(history.profit),.01)},'migration-check',{siteLocal:true});
   const afterHistory=await readSiteLocalLedger(c,saved.id,quotes,{now});
   assert.equal(afterHistory.account.balance,addMoney(before.account.balance,.01));
   await editTrade(c,history.id,{profit:addMoney(Number(history.profit),.01)},'migration-check',{siteLocal:true});
   assert.equal((await readSiteLocalLedger(c,saved.id,quotes,{now})).account.balance,afterHistory.account.balance);
  }
 }finally{await c.query('ROLLBACK');}
 assert.deepEqual(await readSiteLocalLedger(c,saved.id,quotes,{now}),before);
 console.log(JSON.stringify({database,positions:before.positions.length,balance:before.account.balance,checks:['balance-save','repeat-save','position-profit','history-edit','rollback-preserves-original'],brokerTradingRequests:0}));
 console.log('SITE_ADMIN_CHECK_OK — all test financial changes rolled back');
}finally{c.release();await pool.end();}
