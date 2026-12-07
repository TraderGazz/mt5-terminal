import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSiteLocalBranding} from '../services/site-local-branding.js';
import {createSiteLocalAdmin} from '../services/site-local-admin.js';
import {createTransferPreviewApp} from '../services/transfer-preview-app.js';
test('branding save is admin-only and reaches login and account views without financial writes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'site-branding-'));await writeFile(join(dir,'index.html'),'<html></html>');
 const saved={source_login:'2000108452',target_login:'2000138707',captured_at:'2026-12-06T18:00:00Z',account_view:{login:'old',balance:75113149.95,equity:60000000,holder:'Original',company:'Original',server:'Original',accessServer:'Original'}};
 let stored={display_login:'2000138707',holder:'Original',company:'Original',server:'Original',access_server:'Original',email:'private@example.test',phone:'12345'};let writes=0;
 const query=async(sql,params)=>{
  assert.match(sql,/accounts/);assert.equal(params.at(-1),saved.source_login);
  if(sql.startsWith('UPDATE')){writes++;const fields=[...sql.matchAll(/(\w+)=\$(\d+)/g)].filter(m=>m[1]!=='account_number');for(const m of fields)stored[m[1]]=params[Number(m[2])-1];assert.ok(!/balance|equity|margin/.test(sql));}
  return {rows:[{...stored}]};
 };
 const branding=createSiteLocalBranding({query,saved,displayLogin:saved.target_login});
 const auth=(req,res,next)=>{if(!req.headers.authorization)return res.sendStatus(401);req.user={sub:1,role:req.headers.authorization==='Bearer admin'?'admin':'viewer'};next();};
 const requireAdmin=(req,res,next)=>req.user.role==='admin'?next():res.sendStatus(403);
 const readState=async()=>({account:branding.apply(saved.account_view,await branding.read()),positions:[]});
 const localTrading={readBranding:branding.read,writeBranding:branding.write,displayLogin:saved.target_login};
 const router=createSiteLocalAdmin({database:'terminal_migration_test_site_branding',saved,query,readState,authRequired:auth,requireAdmin,legacyAdmin:express.Router(),tradesRouter:express.Router(),mailRouter:express.Router(),localTrading});
 const app=await createTransferPreviewApp({saved,positions:[],clientDir:dir,authRouter:express.Router(),authRequired:auth,historyRouter:express.Router(),siteAdminRouter:router,localTrading,readState,showReviewBanner:false});
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});const base='http://127.0.0.1:'+server.address().port;
 const patch=(body,role='admin')=>fetch(base+'/api/admin/branding',{method:'PATCH',headers:{Authorization:'Bearer '+role,'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  assert.equal((await patch({company:'Denied'},'viewer')).status,403);assert.equal(writes,0);
  assert.equal((await patch({display_login:'1234567890',holder:'Edited',company:'Edited',server:'Edited',access_server:'Edited',balance:0})).status,200);
  assert.equal(writes,1);
  const account=(await(await fetch(base+'/api/account',{headers:{Authorization:'Bearer viewer'}})).json()).account;
  assert.equal(account.login,'1234567890');assert.equal(account.balance,saved.account_view.balance);assert.equal(account.holder,'Edited');
  const publicBranding=await(await fetch(base+'/api/account/public-branding')).json();assert.equal(publicBranding.accountNumber,'1234567890');assert.equal(publicBranding.company,'Edited');assert.equal(publicBranding.email,undefined);assert.equal(publicBranding.phone,undefined);
  assert.equal((await patch({company:'x'.repeat(256)})).status,400);
  assert.equal((await patch({balance:0})).status,400);
  const restarted=createSiteLocalBranding({query,saved,displayLogin:saved.target_login});assert.equal((await restarted.read()).display_login,'1234567890');
 }finally{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
});
