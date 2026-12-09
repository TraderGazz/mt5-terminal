import test from 'node:test';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import {secondBridgeEnvironment,secondProductionArguments,switchSecondWine} from '../services/second-wine-cutover.js';
test('second bridge config changes only the two bridge addresses and retains unrelated secrets/settings',()=>{
 const before='DATABASE_URL=postgres://user:private@127.0.0.1:5433/terminal\r\nJWT_SECRET=private-key\r\nMT5_BRIDGE_URL=http://172.20.0.2:8890/v1\r\nMT5_BRIDGE_WS=ws://172.20.0.2:8890\r\nOTHER=value\r\n';
 const after=dotenv.parse(secondBridgeEnvironment(before)),old=dotenv.parse(before);
 for(const field of ['DATABASE_URL','JWT_SECRET','OTHER'])assert.equal(after[field],old[field]);
 assert.equal(after.MT5_BRIDGE_URL,'http://127.0.0.1:18892/v1');assert.equal(after.MT5_BRIDGE_WS,'ws://127.0.0.1:18892');
 assert.throws(()=>secondBridgeEnvironment(before+'MT5_BRIDGE_URL=duplicate\n'),/Duplicate/);
});
test('production terminal mounts only the verified second profile and exposes ports on loopback',()=>{
 const directory='/root/mt5-second-wine11/stage-test';const stage={expectedLogin:'2000138708',container:'mt5-second-wine11-review',directory,profile:directory+'/profile'};
 const review={Name:'/mt5-second-wine11-review',Image:'sha256:'+'a'.repeat(64),Mounts:[{Source:stage.profile,Destination:'/root/.mt5'},{Source:directory+'/start.sh',Destination:'/test-start.sh'},{Source:'/var/www/terminal2/mt5/container/data',Destination:'/opt/data'}]};
 const args=secondProductionArguments(stage,review);assert.ok(args.includes('127.0.0.1:6081:6080'));assert.ok(args.includes('127.0.0.1:18892:8890'));
 assert.ok(!args.some(s=>s.includes('/root/mt5-account-test/profile-wine11')));
 assert.throws(()=>secondProductionArguments({...stage,expectedLogin:'2000138707'},review),/second account/);
 assert.throws(()=>secondProductionArguments(stage,{...review,Mounts:[]}),/mount/);
});
test('switch rolls back before successful verification and retains a working site if only PM2 save fails',async()=>{
 let rollback=0;const calls=[];
 const steps=Object.fromEntries(['preflight','production','switchService','verifySite','persist'].map(name=>[name,async()=>calls.push(name)]));steps.rollback=async()=>{rollback++;};
 await switchSecondWine(steps);assert.deepEqual(calls,['preflight','production','switchService','verifySite','persist']);assert.equal(rollback,0);
 await assert.rejects(switchSecondWine({...steps,verifySite:async()=>{throw Error('not connected');}}));assert.equal(rollback,1);
 await assert.rejects(switchSecondWine({...steps,persist:async()=>{throw Error('save failed');}}),e=>e.siteAlreadyVerified===true);assert.equal(rollback,1);
 await assert.rejects(switchSecondWine({...steps,preflight:async()=>{throw Error('wrong account');}}));assert.equal(rollback,1);
});
