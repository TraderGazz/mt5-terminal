import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSiteLocalAdmin} from '../services/site-local-admin.js';
import {createTransferPreviewApp} from '../services/transfer-preview-app.js';

test('isolated admin routes serve database sections without exposing broker financial writes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'site-admin-'));await writeFile(join(dir,'index.html'),'<html><body></body></html>');
 const account={login:'site',balance:75113149.95,equity:60000000,margin:30000000,freeMargin:30000000,marginLevel:200};
 const saved={source_login:'2000108452',captured_at:'2026-12-06T18:00:00Z',account_view:account};
 const auth=(req,res,next)=>{const token=req.headers.authorization;if(!token)return res.sendStatus(401);req.user={role:token==='Bearer admin'?'admin':'viewer'};next();};
 const admin=(req,res,next)=>req.user.role==='admin'?next():res.sendStatus(403);
 const legacy=express.Router();let revokes=0;
 legacy.get('/:section',(req,res)=>res.json({section:req.params.section,account:res.locals.siteLocalAccount}));
 legacy.post('/sessions/revoke-all',(req,res)=>res.json({revoked:++revokes}));
 const trades=express.Router();trades.get('/',(req,res)=>res.json({trades:[],totals:{}}));
 const mail=express.Router();mail.get('/',auth,(req,res)=>res.json({items:[]}));
 const readState=async()=>({account,positions:[],source:{marketClosed:true}});
 const query=async(sql,params)=>{assert.match(sql,/FROM accounts WHERE account_number=/);assert.deepEqual(params,['2000108452']);return {rows:[{display_login:'site'}]};};
 assert.throws(()=>createSiteLocalAdmin({database:'terminal'}),/Dedicated/);
 const siteAdminRouter=createSiteLocalAdmin({database:'terminal_migration_test_site_admin',saved,readState,query,authRequired:auth,requireAdmin:admin,legacyAdmin:legacy,tradesRouter:trades,mailRouter:mail});
 const app=await createTransferPreviewApp({saved,positions:[],clientDir:dir,authRouter:express.Router(),authRequired:auth,historyRouter:express.Router(),readState,localTrading:{},siteAdminRouter});
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});const base='http://127.0.0.1:'+server.address().port;
 const headers={Authorization:'Bearer admin'};
 try{
  assert.equal((await fetch(base+'/api/admin/sessions')).status,401);
  assert.equal((await fetch(base+'/api/admin/sessions',{headers:{Authorization:'Bearer viewer'}})).status,403);
  for(const section of ['users','sessions','imports','sync-settings','sync-log','app-settings','mail','report'])assert.equal((await fetch(base+'/api/admin/'+section,{headers})).status,200,section);
  assert.equal((await (await fetch(base+'/api/admin/report',{headers})).json()).account.balance,75113149.95);
  assert.equal((await (await fetch(base+'/api/admin/balance',{headers})).json()).account.balance,75113149.95);
  assert.equal((await (await fetch(base+'/api/admin/branding',{headers})).json()).branding.display_login,'site');
  assert.equal((await fetch(base+'/api/trades',{headers})).status,200);
  for(const path of ['/api/account','/api/positions','/api/mail'])assert.equal((await fetch(base+path,{headers:{Authorization:'Bearer viewer'}})).status,200,path);
  assert.equal((await fetch(base+'/api/admin/sessions/revoke-all',{method:'POST',headers:{Authorization:'Bearer viewer'}})).status,403);
  assert.equal(revokes,0);
  assert.equal((await fetch(base+'/api/admin/sessions/revoke-all',{method:'POST',headers})).status,200);assert.equal(revokes,1);
  for(const [method,path] of [['PATCH','/api/admin/balance'],['DELETE','/api/admin/balance'],['PATCH','/api/admin/sync-settings'],['POST','/api/trades'],['PATCH','/api/trades/123']]){
   assert.ok([403,409].includes((await fetch(base+path,{method,headers})).status),method+' '+path);
  }
 }finally{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
});
