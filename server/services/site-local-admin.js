import {Router} from 'express';

const databasePaths=/^\/(users(?:\/\d+)?|sessions(?:\/(?:\d+\/revoke|revoke-all))?|imports|sync-settings|sync-log|app-settings|mail(?:\/\d+)?|report)$/;
export function siteAdminWriteAllowed(method,path){
 if(method==='POST')return /^\/admin\/(users|sessions\/(?:\d+\/revoke|revoke-all)|mail)$/.test(path);
 if(method==='PATCH')return /^\/admin\/(users\/\d+|app-settings)$/.test(path);
 if(method==='DELETE')return /^\/admin\/(users\/\d+|mail\/\d+)$/.test(path);
 return false;
}
export function createSiteLocalAdmin({database,saved,readState,query,authRequired,requireAdmin,legacyAdmin,tradesRouter,mailRouter}){
 if(!/^terminal_migration_test_site_[a-z0-9_]+$/.test(database||''))throw Error('Dedicated site database required');
 const router=Router();
 router.use('/mail',(req,res,next)=>['GET','HEAD'].includes(req.method)?next():res.sendStatus(403),mailRouter);
 router.use((req,res,next)=>/^\/(admin|trades)(?:\/|$)/.test(req.path)?next():next('router'));
 router.use(authRequired,requireAdmin);
 const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
 router.get('/admin/balance',wrap(async(req,res)=>{
  const {account:a}=await readState();
  res.json({account:{balance:a.balance,equity:a.equity,margin:a.margin,free_margin:a.freeMargin,margin_level:a.marginLevel}});
 }));
 router.get('/admin/branding',wrap(async(req,res)=>{
  const {rows}=await query('SELECT display_login,holder,company,server,access_server,email,phone FROM accounts WHERE account_number=$1',[String(saved.source_login)]);
  res.json({branding:rows[0]||{display_login:saved.account_view.login,holder:saved.account_view.holder,company:saved.account_view.company,server:saved.account_view.server,access_server:saved.account_view.accessServer,email:'',phone:''}});
 }));
 router.use('/admin',async(req,res,next)=>{
  if(!databasePaths.test(req.path))return res.status(409).json({error:'Этот раздел ещё не адаптирован к локальному учёту'});
  if(!['GET','HEAD'].includes(req.method)&&!siteAdminWriteAllowed(req.method,'/admin'+req.path))return res.status(409).json({error:'Эта операция ещё не адаптирована к локальному учёту'});
  try{if(req.path==='/report')res.locals.siteLocalAccount=(await readState()).account;next();}catch(e){next(e);}
 },legacyAdmin);
 router.use('/trades',(req,res,next)=>['GET','HEAD'].includes(req.method)?next():res.status(409).json({error:'Редактирование истории ещё не адаптировано к локальному учёту'}),tradesRouter);
 return router;
}
