import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,writeFile,rm,mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createTransferPreviewApp } from '../services/transfer-preview-app.js';

test('preview normal HTTP entry points preserve snapshot and reject trading writes',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'mt5-preview-'));
  await writeFile(join(directory,'index.html'),'<html><body>client</body></html>');
  await mkdir(join(directory,'assets'));await writeFile(join(directory,'assets','index-abcd1234.js'),'console.log(1)');
  const saved={captured_at:'2026-11-03T21:01:57Z',account_view:{login:'branded',balance:70245308.7,equity:52604986.17,company:'Test'}};
  const view={id:123,symbol:'EURUSDrfd',type:'buy',volume:1,profit:2.675,swap:-10,commission:0};
  const authRouter=express.Router();
  authRouter.get('/ip',(req,res)=>res.json({ip:req.ip}));
  authRouter.post('/login',(req,res)=>res.json({token:'test'}));
  const authRequired=(req,res,next)=>req.headers.authorization==='Bearer test'?next():res.sendStatus(401);
  const historyRouter=express.Router();
  historyRouter.get('/',authRequired,(req,res)=>res.json({history:true}));
  let ready=true;
  const app=await createTransferPreviewApp({saved,positions:[{model:{view}}],clientDir:directory,authRouter,authRequired,historyRouter,isReady:()=>ready});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const base='http://127.0.0.1:'+server.address().port;
  const headers={Authorization:'Bearer test'};
  try {
    const trace={trace:'0123456789abcdef',events:[{phase:'tap',route:'/history',ms:123}]};
    assert.equal((await fetch(base+'/api/mobile-trace',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(trace)})).status,401);
    assert.equal((await fetch(base+'/api/mobile-trace',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(trace)})).status,204);
    assert.equal((await (await fetch(base+'/api/auth/ip',{headers:{'X-Forwarded-For':'198.51.100.27'}})).json()).ip,'198.51.100.27');
    const cached=await fetch(base+'/mobile/assets/index-abcd1234.js');assert.equal(cached.status,200);assert.match(cached.headers.get('cache-control'),/max-age=31536000, immutable/);
    assert.equal((await fetch(base+'/api/health')).headers.get('cache-control'),'no-store');
    ready=false;assert.equal((await fetch(base+'/api/health')).status,503);
    ready=true;assert.equal((await fetch(base+'/api/health')).status,200);
    const missingAsset=await fetch(base+'/mobile/assets/obsolete.js');
    assert.equal(missingAsset.status,404);assert.ok(!missingAsset.headers.get('content-type').includes('text/html'));
    assert.equal((await fetch(base+'/api/account')).status,401);
    assert.deepEqual((await (await fetch(base+'/api/account',{headers})).json()).account,saved.account_view);
    assert.equal((await (await fetch(base+'/api/positions',{headers})).json()).positions[0].profit,2.68);
    assert.deepEqual((await (await fetch(base+'/api/quotes')).json()).quotes,[]);
    saved.payload = {siteQuotes:[{symbol:'EURUSDrfd',bid:1.11369,ask:1.11389,time:'2026-11-06T15:00:00Z'}]};
    assert.deepEqual((await (await fetch(base+'/api/quotes')).json()).quotes,saved.payload.siteQuotes);

    assert.equal((await fetch(base+'/api/history',{headers})).status,200);
    assert.equal((await fetch(base+'/api/auth/login',{method:'POST'})).status,200);
    for(const [method,path] of [['POST','/api/trading/close'],['PATCH','/api/trading/position/123'],['DELETE','/api/trades/1'],['POST','/api/admin/users']]) {
      assert.equal((await fetch(base+path,{method,headers})).status,403);
    }
    for(const path of ['/mobile/login','/mobile/trade','/mobile/index.html']) {
      const response=await fetch(base+path);
      assert.match(await response.text(),/ТЕСТОВАЯ КОПИЯ/);
      assert.equal(response.headers.get('cache-control'),'no-store');
    }
  } finally {
    await new Promise(resolve=>server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  }
});


test('local quote list is display-only and does not change server-valued positions',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'mt5-quote-list-'));
 await writeFile(join(directory,'index.html'),'<html><body>client</body></html>');
 const account={login:'site',balance:75113149.95};
 const position={id:123,symbol:'EURUSDrfd',type:'buy',profit:-12345.67,currentPrice:1.08};
 const listed=['EURUSDrfd','USDRUBrfd','XAUUSDrfd','GBPUSDrfd'].map(symbol=>({symbol,bid:1.2,ask:1.3,time:'2026-12-04T20:54:58Z'}));
 const authRequired=(req,res,next)=>req.headers.authorization==='Bearer test'?next():res.sendStatus(401);
 const app=await createTransferPreviewApp({saved:{captured_at:'2026-12-06T18:00:00Z',account_view:account},
  positions:[],clientDir:directory,authRouter:express.Router(),authRequired,historyRouter:express.Router(),
  readState:async()=>({account,positions:[position],source:{live:false,marketClosed:true}}),
  localTrading:{displayLogin:'2000138707',displayQuotes:async()=>listed},showReviewBanner:false});
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const base='http://127.0.0.1:'+server.address().port;
 try{
  const html=await (await fetch(base+'/mobile/login')).text();
  assert.doesNotMatch(html,/transfer-preview-status|--transfer-review-bar|ТЕСТОВАЯ КОПИЯ/);
  assert.equal((await (await fetch(base+'/api/account/public-branding')).json()).accountNumber,'2000138707');
  assert.equal(account.login,'site'); // The financial capture remains untouched.
  assert.deepEqual((await (await fetch(base+'/api/quote-list')).json()).quotes,listed);
  assert.deepEqual((await (await fetch(base+'/api/quotes')).json()).quotes,[]);
  assert.deepEqual((await (await fetch(base+'/api/positions',{headers:{Authorization:'Bearer test'}})).json()).positions,[position]);
  assert.deepEqual((await (await fetch(base+'/api/account',{headers:{Authorization:'Bearer test'}})).json()).account,account);
  assert.equal((await fetch(base+'/api/mobile-snapshot')).status,401);
  assert.deepEqual(await (await fetch(base+'/api/mobile-snapshot',{headers:{Authorization:'Bearer test'}})).json(),{account,positions:[position],source:{live:false,marketClosed:true}});
 }finally{await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});}
});
