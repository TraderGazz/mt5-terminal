import {ticketRepairFinancialDigest,repairLongSiteTickets} from '../services/site-local-tickets.js';
import {editTrade} from '../services/closed-trade-edits.js';
import {createSiteLocalAdmin} from '../services/site-local-admin.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import express from 'express';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSiteLocalReview} from '../services/site-local-review.js';
import {createTransferPreviewApp} from '../services/transfer-preview-app.js';
import {readFile} from 'node:fs/promises';
import {normalizePosition} from '../services/mt5-bridge/normalize.js';
import {prepareTransfer,importPreparedTransfer} from '../services/transfer-staging.js';
import {initializeSiteLocalLedger,readSiteLocalLedger,closeSiteLocalPosition,openSiteLocalPosition,modifySiteLocalPosition,editSiteLocalAccount,editSiteLocalPosition,resetSiteLocalPositions} from '../services/site-local-ledger.js';

test('site-only PostgreSQL book: multiple concurrent closes, rollback, restart and stale quote safety',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const admin=new pg.Client({connectionString:process.env.TEST_DATABASE_URL});await admin.connect();
 const database='terminal_migration_test_site_int_'+process.pid+'_'+Date.now();
 await admin.query('CREATE DATABASE '+database);
 const url=new URL(process.env.TEST_DATABASE_URL);url.pathname='/'+database;
 const pool=new pg.Pool({connectionString:url.href,max:4});
 const now=Date.parse('2026-11-09T15:00:00Z');
 const raws=[123,124].map(ticket=>({ticket,symbol:'EURUSDrfd',type:0,volume:1,price_open:1.12,price_current:1.11,profit:-80000,swap:-500,commission:0,time:1793700000,sl:0,tp:0}));
 const views=raws.map(normalizePosition);
 const account={login:'branding',leverage:40,currency:'RUB',balance:1000000,equity:839000,margin:200000,freeMargin:639000,marginLevel:419.5,floatingProfit:-161000};
 const fx={symbol:'USDRUBrfd',bid:79.9,ask:80,time:new Date(now).toISOString()};
 const snapshot={version:1,completedAt:new Date(now).toISOString(),brokerAccount:{login:'old',currency:'RUB',equity:839000,margin:200000,margin_level:419.5},brokerPositions:{opened:raws},sitePositions:{positions:views},siteAccount:{account},settings:{position_overrides:[]},referenceQuotes:{USDRUBrfd:fx}};
 const specifications={EURUSDrfd:{calculation:'forex',contractSize:100000,referenceRate:79.95,accountCurrency:'RUB',profitCurrency:'USD',conversionSymbol:'USDRUBrfd'}};
 const quotes={EURUSDrfd:{symbol:'EURUSDrfd',bid:1.111,ask:1.1112,time:new Date(now).toISOString()},USDRUBrfd:fx};
 const tx=async work=>{const c=await pool.connect();try{await c.query('BEGIN');const result=await work(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
 try{
  for(const path of ['init.sql','migrations/014_closed_trade_edits.sql','migrations/017_transfer_staging.sql','migrations/019_site_local_ledger.sql','migrations/020_site_local_admin.sql'])await pool.query(await readFile(new URL('../../database/'+path,import.meta.url),'utf8'));
  const imported=await tx(c=>importPreparedTransfer(c,prepareTransfer(snapshot,'old','new',specifications),snapshot));
  const id=imported.id;
  await assert.rejects(tx(c=>initializeSiteLocalLedger(c,id,{'123':200000})),/complete margin/);
  await assert.rejects(tx(c=>initializeSiteLocalLedger(c,id,{'123':1,'124':1})),/match captured/);
  await tx(c=>initializeSiteLocalLedger(c,id,{'123':100000,'124':100000}));
  await tx(c=>initializeSiteLocalLedger(c,id,{'123':100000,'124':100000}));
  const initial=await tx(c=>readSiteLocalLedger(c,id,quotes,{now}));
  assert.equal(initial.positions.length,2);assert.equal(initial.account.balance,1000000);
  assert.equal(initial.source.brokerTradingRequests,0);
  const edited=await tx(c=>editSiteLocalAccount(c,id,{balance:initial.account.balance+100.25},'admin',quotes,{now}));
  assert.equal(edited.balance,initial.account.balance+100.25);
  assert.equal(edited.equity,initial.account.equity);
  await tx(c=>editSiteLocalAccount(c,id,{balance:edited.balance},'admin',quotes,{now}));
  assert.equal((await tx(c=>readSiteLocalLedger(c,id,quotes,{now}))).account.balance,edited.balance);
  const cleared=await tx(c=>editSiteLocalAccount(c,id,{},'admin',quotes,{now,reset:true}));
  assert.deepEqual(cleared,initial.account);
  await assert.rejects(tx(c=>editSiteLocalAccount(c,id,{balance:NaN},'admin',quotes,{now})),/Некорректное/);
  const target=initial.positions.find(p=>p.id===123);
  await tx(c=>editSiteLocalPosition(c,id,123,{profit:target.profit+500,swap:target.swap+20},'admin',quotes,{now}));
  let editedState=await tx(c=>readSiteLocalLedger(c,id,quotes,{now}));
  assert.equal(editedState.positions.find(p=>p.id===123).profit,target.profit+500);
  assert.equal(editedState.account.equity,initial.account.equity+520);
  assert.equal(editedState.account.balance,initial.account.balance);
  await tx(c=>editSiteLocalPosition(c,id,123,{volume:2},'admin',quotes,{now}));
  const lotEdit=await tx(c=>readSiteLocalLedger(c,id,quotes,{now}));
  assert.equal(lotEdit.positions.find(p=>p.id===123).volume,2);
  assert.deepEqual(lotEdit.account,editedState.account);
  await tx(c=>editSiteLocalPosition(c,id,123,{},'admin',quotes,{now,reset:true}));
  assert.deepEqual((await tx(c=>readSiteLocalLedger(c,id,quotes,{now}))).account,initial.account);
  await tx(c=>editSiteLocalPosition(c,id,124,{profit:12345},'admin',quotes,{now}));
  assert.equal((await tx(c=>resetSiteLocalPositions(c,id,'admin'))).cleared,1);
  assert.deepEqual((await tx(c=>readSiteLocalLedger(c,id,quotes,{now}))).account,initial.account);
  // New manual history contributes once, and disappears again when the row is removed.
  const {rows:[manual]}=await pool.query("INSERT INTO trades(ticket,deal_type,type,symbol,profit,swap,commission,close_time,count_in_balance) VALUES(-999999,'balance','','',100,0,0,now(),true) RETURNING id");
  assert.equal((await tx(c=>readSiteLocalLedger(c,id,quotes,{now}))).account.balance,initial.account.balance+100);
  await pool.query('DELETE FROM trades WHERE id=$1',[manual.id]);
  assert.deepEqual((await tx(c=>readSiteLocalLedger(c,id,quotes,{now}))).account,initial.account);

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
  const {rows:[localHistory]}=await pool.query('SELECT * FROM trades ORDER BY id LIMIT 1');
  await tx(c=>editTrade(c,localHistory.id,{profit:Number(localHistory.profit)+1},'admin',{siteLocal:true}));
  const historyEdited=await tx(c=>readSiteLocalLedger(c,id,{}, {now}));
  assert.equal(historyEdited.account.balance,after.account.balance+1);
  assert.equal(historyEdited.account.equity,after.account.equity+1);
  await tx(c=>editTrade(c,localHistory.id,{profit:Number(localHistory.profit)+1},'admin',{siteLocal:true}));
  assert.equal((await tx(c=>readSiteLocalLedger(c,id,{}, {now}))).account.balance,historyEdited.account.balance);
  await tx(c=>editTrade(c,localHistory.id,{profit:Number(localHistory.profit)},'admin',{siteLocal:true}));
  assert.deepEqual((await tx(c=>readSiteLocalLedger(c,id,{}, {now}))).account,after.account);
  const check=await pool.connect();await check.query('BEGIN');
  try{
   await check.query('DELETE FROM trades WHERE id=$1',[localHistory.id]);
   assert.equal((await closeSiteLocalPosition(check,id,Number(localHistory.position_id),{},'admin',{now})).repeated,true);
  }finally{await check.query('ROLLBACK');check.release();}

  // Repeat after restart needs neither a market quote nor an upstream connection.
  const repeated=await tx(c=>closeSiteLocalPosition(c,id,124,{},'admin',{now:now+999999}));
  assert.equal(repeated.repeated,true);
  const restarted=await tx(c=>readSiteLocalLedger(c,id,{}, {now:now+999999}));
  assert.deepEqual(restarted.account,after.account);
  assert.equal((await pool.query('SELECT count(*)::int n FROM site_local_settlements')).rows[0].n,2);
  const body={type:'buy',volume:.1,clientRequestId:'request-123456'};
  const opened=await tx(c=>openSiteLocalPosition(c,id,body,quotes,'admin',{now}));
  const duplicate=await tx(c=>openSiteLocalPosition(c,id,body,quotes,'admin',{now}));
  assert.equal(duplicate.repeated,true);assert.equal(duplicate.order,opened.order);
  const withNew=await tx(c=>readSiteLocalLedger(c,id,quotes,{now}));
  assert.equal(withNew.positions.length,1);assert.ok(withNew.account.equity<after.account.equity);
  assert.ok(withNew.account.margin>0);
  await tx(c=>modifySiteLocalPosition(c,id,opened.order,{stopLoss:1.1,takeProfit:1.12},quotes,{now}));
  const modified=await tx(c=>readSiteLocalLedger(c,id,quotes,{now}));assert.equal(modified.positions[0].stopLoss,1.1);
  await tx(c=>closeSiteLocalPosition(c,id,opened.order,quotes,'admin',{now}));
  const last=await tx(c=>readSiteLocalLedger(c,id,{}, {now}));
  assert.equal(last.account.equity,withNew.account.equity);
  assert.equal(last.account.balance,withNew.account.equity);
  assert.equal(last.account.margin,0);
  assert.equal(last.account.floatingProfit,0);
  assert.equal((await pool.query("SELECT count(*)::int n FROM deal_legs WHERE position_id=$1",[opened.order])).rows[0].n,2);
  assert.equal(Number((await pool.query('SELECT stop_loss FROM trades WHERE position_id=$1',[opened.order])).rows[0].stop_loss),1.1);
  const {rows:[saved]}=await pool.query('SELECT * FROM transfer_snapshots WHERE id=$1',[id]);
  const {rows:stored}=await pool.query('SELECT * FROM transferred_positions WHERE snapshot_id=$1',[id]);
  const requests=[];
  const local=createSiteLocalReview({pool,saved,positions:stored,baseUrl:'http://127.0.0.1:8890/v1',now:()=>now,fetchImpl:async(url,options)=>{
   requests.push(url.pathname);assert.equal(options.method,'GET');assert.equal(url.pathname,'/v1/quote');
   const symbol=url.searchParams.get('symbol');const q=quotes[symbol];
   return {ok:true,json:async()=>({...q,time:'2026.11.09T18:00:00Z'})};
  }});
  const directory=await mkdtemp(join(tmpdir(),'site-local-http-'));
  const desktop=join(directory,'preview-desktop');await mkdir(desktop);
  await writeFile(join(directory,'index.html'),'<body>mobile</body>');
  for(const file of ['index.html','login.html'])await writeFile(join(desktop,file),'<body>pc</body>');
  const auth=(req,res,next)=>{if(!req.headers.authorization)return res.status(401).json({});req.user={sub:'1',role:req.headers.authorization==='Bearer admin'?'admin':'viewer'};next();};
  const siteAdminRouter=createSiteLocalAdmin({database,saved,readState:local.readState,query:(...args)=>pool.query(...args),authRequired:auth,requireAdmin:(req,res,next)=>req.user.role==='admin'?next():res.sendStatus(403),legacyAdmin:express.Router(),tradesRouter:express.Router(),mailRouter:express.Router(),localTrading:local});
  const app=await createTransferPreviewApp({saved,positions:stored,clientDir:directory,desktopDir:desktop,authRouter:express.Router(),authRequired:auth,historyRouter:express.Router(),readState:local.readState,localTrading:local,siteAdminRouter});
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  try{
   const base='http://127.0.0.1:'+server.address().port;
   const post=(path,body,role='admin')=>fetch(base+'/api'+path,{method:'POST',headers:{Authorization:'Bearer '+role,'Content-Type':'application/json'},body:JSON.stringify(body)});
   assert.equal((await post('/trading/open',{...body,clientRequestId:'http-open-001'},'viewer')).status,403);
   assert.equal((await fetch(base+'/api/positions')).status,401);
   const openResponse=await post('/trading/open',{...body,clientRequestId:'http-open-001'});assert.equal(openResponse.status,200);
   const openedHttp=await openResponse.json();
   const patch=(path,body,role='admin')=>fetch(base+'/api'+path,{method:'PATCH',headers:{Authorization:'Bearer '+role,'Content-Type':'application/json'},body:JSON.stringify(body)});
   const balanceBefore=(await local.readState()).account.balance;
   assert.equal((await patch('/admin/balance',{balance:balanceBefore+1},'viewer')).status,403);
   assert.equal((await patch('/admin/balance',{balance:balanceBefore+1})).status,200);
   assert.equal((await local.readState()).account.balance,balanceBefore+1);
   assert.equal((await patch('/admin/balance',{balance:balanceBefore})).status,200);
   assert.equal((await patch('/trading/position/'+openedHttp.order,{profit:123.45},'viewer')).status,403);
   assert.equal((await patch('/trading/position/'+openedHttp.order,{profit:123.45})).status,200);
   assert.equal((await local.readState()).positions[0].profit,123.45);
   assert.equal((await fetch(base+'/api/trading/position/'+openedHttp.order,{method:'DELETE',headers:{Authorization:'Bearer admin'}})).status,200);

   const data=await(await fetch(base+'/api/positions',{headers:{Authorization:'Bearer admin'}})).json();assert.equal(data.count,1);
   assert.equal((await post('/trading/position/'+openedHttp.order+'/modify',{stopLoss:1.1,takeProfit:1.12})).status,200);
   assert.equal((await post('/trading/close',{ticket:openedHttp.order})).status,200);
   assert.equal((await post('/trading/close',{ticket:openedHttp.order})).status,200);
   assert.equal((await post('/trading/close',{ticket:123,volume:.1})).status,400);
   assert.equal((await post('/admin/reset',{})).status,403);
   const stopOpen=await(await post('/trading/open',{...body,clientRequestId:'http-stop-001',takeProfit:1.12})).json();
   assert.ok(stopOpen.order);
   quotes.EURUSDrfd={...quotes.EURUSDrfd,bid:1.121,ask:1.1212};
   assert.equal((await local.evaluateStops()).closed,1);
   assert.equal((await local.readState()).positions.length,0);
   assert.ok(requests.length>0);assert.ok(requests.every(path=>path==='/v1/quote'));
  }finally{await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});}


  // Reproduce the earlier long-ticket format for one open and one closed local position.
  const extra=await tx(c=>openSiteLocalPosition(c,id,{...body,clientRequestId:'repair-open-001'},quotes,'admin',{now}));
  assert.ok(extra.order>=2000000000&&extra.order<=9999999999);
  const {rows:[closedPosition]}=await pool.query("SELECT original_ticket FROM transferred_positions WHERE snapshot_id=$1 AND model->>'siteLocalNew'='true' AND status='closed' ORDER BY id DESC LIMIT 1",[id]);
  const originals=[extra.order,Number(closedPosition.original_ticket)];
  await tx(async c=>{
   for(let i=0;i<originals.length;i++){
    const old=originals[i],long=3000000000000000+i;
    const {rows:[p]}=await c.query('SELECT id,model FROM transferred_positions WHERE snapshot_id=$1 AND original_ticket=$2',[id,old]);
    p.model.originalTicket=long;p.model.raw.id=long;p.model.view.id=long;
    await c.query('UPDATE transferred_positions SET original_ticket=$1,model=$2 WHERE id=$3',[long,p.model,p.id]);
    for(const table of ['trades','deal_legs'])for(const column of ['ticket','position_id','order_ticket'])await c.query(`UPDATE ${table} SET ${column}=$1 WHERE ${column}=$2`,[long,old]);
    await c.query('UPDATE site_local_open_requests SET ticket=$1 WHERE snapshot_id=$2 AND ticket=$3',[long,id,old]);
   }
  });
  const accountBefore=(await tx(c=>readSiteLocalLedger(c,id,quotes,{now}))).account;
  const mapping=await tx(async c=>{const before=await ticketRepairFinancialDigest(c);const map=await repairLongSiteTickets(c,id);assert.equal(await ticketRepairFinancialDigest(c),before);return map;});
  assert.equal(mapping.length,2);assert.ok(mapping.every(m=>m.ticket>=2000000000&&m.ticket<=9999999999));
  assert.deepEqual((await tx(c=>readSiteLocalLedger(c,id,quotes,{now}))).account,accountBefore);
  assert.equal((await tx(c=>repairLongSiteTickets(c,id))).length,0);
  const reopened=await tx(c=>openSiteLocalPosition(c,id,{...body,clientRequestId:'repair-open-001'},quotes,'admin',{now}));
  assert.equal(reopened.repeated,true);assert.ok(mapping.some(m=>m.ticket===reopened.order));
  await tx(c=>closeSiteLocalPosition(c,id,reopened.order,quotes,'admin',{now}));
  assert.equal((await tx(c=>closeSiteLocalPosition(c,id,reopened.order,quotes,'admin',{now}))).repeated,true);

 }finally{
  await pool.end();await admin.query('DROP DATABASE '+database);await admin.end();
 }
});
