const limits={display_login:32,holder:255,company:255,server:64,access_server:64,email:255,phone:64};
export function createSiteLocalBranding({query,saved,displayLogin}){
 const fallback={display_login:displayLogin,holder:saved.account_view.holder||'',company:saved.account_view.company||'',server:saved.account_view.server||'',access_server:saved.account_view.accessServer||'',email:'',phone:''};
 async function read(){const {rows}=await query('SELECT display_login,holder,company,server,access_server,email,phone FROM accounts WHERE account_number=$1',[String(saved.source_login)]);return rows[0]||fallback;}
 async function write(body){
  const params=[],updates=[];
  for(const [field,max] of Object.entries(limits))if(body?.[field]!==undefined){
   if(typeof body[field]!=='string'||body[field].length>max)throw Object.assign(Error('Invalid branding field: '+field),{status:400});
   params.push(body[field]);updates.push(field+'=$'+params.length);
  }
  if(!updates.length)throw Object.assign(Error('No branding fields supplied'),{status:400});
  params.push(String(saved.source_login));
  const {rows}=await query('UPDATE accounts SET '+updates.join(',')+',updated_at=now() WHERE account_number=$'+params.length+' RETURNING display_login,holder,company,server,access_server,email,phone',params);
  if(!rows[0])throw Object.assign(Error('Site branding row not found'),{status:409});
  return rows[0];
 }
 function apply(account,branding){return {...account,login:branding.display_login||displayLogin,holder:branding.holder||account.holder,company:branding.company||account.company,server:branding.server||account.server,accessServer:branding.access_server||account.accessServer};}
 return {read,write,apply};
}
