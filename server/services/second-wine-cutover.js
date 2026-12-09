export function secondBridgeEnvironment(original){
 const replacements={MT5_BRIDGE_URL:'http://127.0.0.1:18892/v1',MT5_BRIDGE_WS:'ws://127.0.0.1:18892'};
 let updated=original;
 for(const [key,value] of Object.entries(replacements)){
  const pattern=new RegExp('^[ \t]*(?:export[ \t]+)?'+key+'[ \t]*=.*$','gm');
  const matches=updated.match(pattern)||[];if(matches.length>1)throw Error('Duplicate bridge setting: '+key);
  updated=matches.length?updated.replace(pattern,key+'='+value):updated+'\n'+key+'='+value+'\n';
 }
 return updated;
}
export function secondProductionArguments(stage,review){
 if(stage.expectedLogin!=='2000138708'||stage.container!=='mt5-second-wine11-review'||review.Name!=='/mt5-second-wine11-review')throw Error('Verified second account stage required');
 if(!stage.directory.startsWith('/root/mt5-second-wine11/stage-')||stage.directory.includes('/../')||stage.profile!==stage.directory+'/profile')throw Error('Unexpected stage directory');
 for(const [source,destination] of [[stage.profile,'/root/.mt5'],[stage.directory+'/start.sh','/test-start.sh'],['/var/www/terminal2/mt5/container/data','/opt/data']]){
  if(!review.Mounts.some(m=>m.Source===source&&m.Destination===destination))throw Error('Unexpected staged container mount');
 }
 if(!/^sha256:[a-f0-9]{64}$/.test(review.Image||''))throw Error('Expected verified image ID');
 return ['create','--name','mt5-terminal-mt52-wine11','--restart','unless-stopped','--network','bridge','--shm-size','1g','-p','127.0.0.1:6081:6080','-p','127.0.0.1:18892:8890','--env-file',stage.directory+'/container.env','--mount','type=bind,src='+stage.profile+',dst=/root/.mt5','--mount','type=bind,src='+stage.directory+'/start.sh,dst=/test-start.sh,readonly','--mount','type=bind,src=/var/www/terminal2/mt5/container/data,dst=/opt/data,readonly','--entrypoint','/bin/bash',review.Image,'/test-start.sh'];
}
export async function switchSecondWine(steps){
 let changed=false,verified=false;
 try{
  await steps.preflight();changed=true;
  await steps.production();await steps.switchService();await steps.verifySite();verified=true;
  await steps.persist();
 }catch(error){
  if(changed&&!verified){try{await steps.rollback();}catch(rollback){throw new AggregateError([error,rollback],'Second-site rollback needs attention');}}
  if(verified)error.siteAlreadyVerified=true;
  throw error;
 }
}
