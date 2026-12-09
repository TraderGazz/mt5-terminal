import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForSiteDatabase,probeSiteDatabases} from '../services/site-startup-recovery.js';
test('database startup recovers from refused/terminated connections instead of abandoning the launch',async()=>{
 let calls=0,pauses=0;
 const result=await waitForSiteDatabase(async()=>{calls++;if(calls===1)throw Object.assign(Error('refused'),{code:'ECONNREFUSED'});if(calls===2)throw Error('Connection terminated unexpectedly');return {snapshot:1};},{pause:async()=>{pauses++;},log(){}});
 assert.deepEqual(result,{snapshot:1});assert.equal(calls,3);assert.equal(pauses,2);
});
test('permanent configuration errors fail immediately and transient waits are bounded',async()=>{
 let calls=0;
 await assert.rejects(waitForSiteDatabase(async()=>{calls++;throw Object.assign(Error('wrong password'),{code:'28P01'});},{pause:async()=>{},log(){}}));assert.equal(calls,1);
 calls=0;await assert.rejects(waitForSiteDatabase(async()=>{calls++;throw Object.assign(Error('refused'),{code:'ECONNREFUSED'});},{attempts:3,pause:async()=>{},log(){}}));assert.equal(calls,3);
});
test('both database pools are rechecked and recover without a financial write',async()=>{
 let available=false;
 const query=async()=>{if(!available)throw Error('Connection terminated unexpectedly');return {rows:[{n:1}]};};
 assert.equal(await probeSiteDatabases(query,async()=>({})),false);
 available=true;assert.equal(await probeSiteDatabases(query,query),true);
});
