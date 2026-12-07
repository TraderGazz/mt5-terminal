import {Router} from 'express';

const databasePaths=/^\/(users(?:\/\d+)?|sessions(?:\/(?:\d+\/revoke|revoke-all))?|imports|sync-settings|sync-log|app-settings|mail(?:\/\d+)?|report)$/;
export function siteAdminWriteAllowed(method,path){
 if(method==='POST'&&path==='/trades')return true;
 if(['PATCH','DELETE'].includes(method)&&/^\/trades\/\d+$/.test(path))return true;
 if(method==='DELETE'&&path==='/trading/positions')return true;
 if(method==='POST')return /^\/admin\/(users|sessions\/(?:\d+\/revoke|revoke-all)|mail)$/.test(path);
 if(method==='PATCH')return /^\/admin\/(users\/\d+|app-settings|balance|branding)$/.test(path)||/^\/trading\/position\/\d+$/.test(path);
 if(method==='DELETE')return /^\/admin\/(users\/\d+|mail\/\d+|balance)$/.test(path)||/^\/trading\/position\/\d+$/.test(path);
 return false;
}
export function createSiteLocalAdmin({database,saved,readState,query,authRequired,requireAdmin,legacyAdmin,tradesRouter,mailRouter,localTrading}){
 if(!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Dedicated site database required');
 const router=Router();
 router.use('/mail',(req,res,next)=>['GET','HEAD'].includes(req.method)?next():res.sendStatus(403),mailRouter);
 router.use((req,res,next)=>/^\/(admin|trades|trading)(?:\/|$)/.test(req.path)?next():next('router'));
 router.use(authRequired,requireAdmin);
 const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
 router.get('/admin/balance',wrap(async(req,res)=>{
  const {account:a}=await readState();
  res.json({account:{balance:a.balance,equity:a.equity,margin:a.margin,free_margin:a.freeMargin,margin_level:a.marginLevel}});
 }));
 if(localTrading?.editAccount){
  const accountResponse=a=>({account:{balance:a.balance,equity:a.equity,margin:a.margin,free_margin:a.freeMargin,margin_level:a.marginLevel}});
  router.patch('/admin/balance',wrap(async(req,res)=>res.json(accountResponse(await localTrading.editAccount(req.body,req.user.sub)))));
  router.delete('/admin/balance',wrap(async(req,res)=>res.json(accountResponse(await localTrading.editAccount({},req.user.sub,true)))));
  router.patch('/trading/position/:ticket',wrap(async(req,res)=>res.json(await localTrading.editPosition(Number(req.params.ticket),req.body,req.user.sub))));
  router.delete('/trading/positions',wrap(async(req,res)=>res.json(await localTrading.resetPositions(req.user.sub))));
  router.delete('/trading/position/:ticket',wrap(async(req,res)=>res.json(await localTrading.editPosition(Number(req.params.ticket),{},req.user.sub,true))));
 }
 router.patch('/admin/branding',wrap(async(req,res)=>{
  if(!localTrading?.writeBranding)return res.status(409).json({error:'Branding editing unavailable'});
  res.json({branding:await localTrading.writeBranding(req.body)});
 }));
 router.get('/admin/branding',wrap(async(req,res)=>{
  if(localTrading?.readBranding)return res.json({branding:await localTrading.readBranding()});
  const {rows}=await query('SELECT display_login,holder,company,server,access_server,email,phone FROM accounts WHERE account_number=$1',[String(saved.source_login)]);
  const branding=rows[0]||{display_login:saved.account_view.login,holder:saved.account_view.holder,company:saved.account_view.company,server:saved.account_view.server,access_server:saved.account_view.accessServer,email:'',phone:''};
  res.json({branding:localTrading?.displayLogin?{...branding,display_login:localTrading.displayLogin}:branding});
 }));
 router.use('/admin',async(req,res,next)=>{
  if(!databasePaths.test(req.path))return res.status(409).json({error:'Этот раздел ещё не адаптирован к локальному учёту'});
  if(!['GET','HEAD'].includes(req.method)&&!siteAdminWriteAllowed(req.method,'/admin'+req.path))return res.status(409).json({error:'Эта операция ещё не адаптирована к локальному учёту'});
  try{if(req.path==='/report')res.locals.siteLocalAccount=(await readState()).account;next();}catch(e){next(e);}
 },legacyAdmin);
 router.use('/trades',(req,res,next)=>{res.locals.siteLocalLedger=true;next();},tradesRouter);
 return router;
}
