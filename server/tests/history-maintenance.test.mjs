import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {readFile} from 'node:fs/promises';
const adminSource=(await readFile(new URL('../routes/admin.js',import.meta.url),'utf8')).replace(/^import .*;$/gm,'').replace(/export (?=(?:async )?function)/g,'').replace('export default router;','return router;');
const authSource=(await readFile(new URL('../routes/auth.js',import.meta.url),'utf8')).replace(/^import .*;$/gm,'').replace(/export (?=(?:async )?function)/g,'').replace(/export (?=(?:async )?function)/g,'').replace('export default router;','return router;');
test('history maintenance setting is independent, boolean-only, admin-only, and exposed to signed-in clients',async()=>{
 let settings={history_visible_to_viewer:true,trade_maintenance_mode:true,history_maintenance_mode:false,mobile_history_edit_visible:true};let writes=0;
 const query=async(sql,params)=>{
  if(sql.includes('active, role'))return {rows:[{active:true,role:params[0]==='admin'?'admin':'viewer'}]};
  if(sql.startsWith('UPDATE app_settings')){writes++;for(const m of sql.matchAll(/(\w+) = \$(\d+)/g))settings[m[1]]=params[Number(m[2])-1];}
  if(sql.includes('app_settings'))return {rows:[{...settings}]};
  throw Error('Unexpected SQL '+sql);
 };
 const jwt={verify:token=>({sub:token,role:token})};const pass=(req,res,next)=>next();
 const auth=new Function('Router','jwt','query','requireDb','isDbReady',authSource)(express.Router,jwt,query,pass,()=>true);
 const authRequired=(req,res,next)=>{if(!req.headers.authorization)return res.sendStatus(401);req.user={role:req.headers.authorization.split(' ')[1]};next();};
 const admin=new Function('Router','query','requireDb','authRequired','requireRole',adminSource)(express.Router,query,pass,authRequired,role=>(req,res,next)=>req.user.role===role?next():res.sendStatus(403));
 const app=express();app.use(express.json());app.use('/admin',admin);app.use('/auth',auth);
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});const base='http://127.0.0.1:'+server.address().port;
 const patch=(body,role='admin')=>fetch(base+'/admin/app-settings',{method:'PATCH',headers:{Authorization:'Bearer '+role,'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  assert.equal((await patch({history_maintenance_mode:true},'viewer')).status,403);assert.equal(writes,0);
  assert.equal((await patch({history_maintenance_mode:'true'})).status,400);assert.equal(writes,0);
  assert.equal((await patch({history_maintenance_mode:true})).status,200);assert.equal(settings.trade_maintenance_mode,true);assert.equal(settings.history_visible_to_viewer,true);
  let me=await(await fetch(base+'/auth/me',{headers:{Authorization:'Bearer viewer'}})).json();assert.equal(me.historyMaintenanceMode,true);assert.equal(me.tradeMaintenanceMode,true);
  assert.equal((await patch({history_maintenance_mode:false})).status,200);
  me=await(await fetch(base+'/auth/me',{headers:{Authorization:'Bearer viewer'}})).json();assert.equal(me.historyMaintenanceMode,false);assert.equal(me.tradeMaintenanceMode,true);
 }finally{await new Promise(r=>server.close(r));}
});
