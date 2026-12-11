import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {preferHttpSnapshot,createMobileHttpFeed} from '../src/api/mobileHttpFeed.ts';
const safari='Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1';
test('only primary Safari defaults to HTTPS, including standalone iPhone',()=>{
 assert.equal(preferHttpSnapshot(safari,true),true);
 assert.equal(preferHttpSnapshot(safari.replace(/ Version.*$/,''),true),true);
 assert.equal(preferHttpSnapshot(safari,false,'1'),false);
 assert.equal(preferHttpSnapshot(safari+' CriOS/143.0',true),false);
 assert.equal(preferHttpSnapshot(safari,true,'0'),false);
 assert.equal(preferHttpSnapshot('Chrome/143',true,'1'),true);
});
test('failed snapshot retries, updates recover and stop prevents further requests',async()=>{
 let calls=0,failures=0;const received=[];
 const feed=createMobileHttpFeed({intervalMs:10,load:async()=>{if(++calls===1)throw Error('offline');return {account:{balance:75113149.95},positions:[{profit:-12345.67}]};},receive:x=>received.push(x),failed:()=>failures++,needed:()=>true});
 feed.start();await wait(55);feed.stop();const stopped=calls;await wait(25);
 assert.equal(failures,1);assert.ok(received.length>=1);assert.equal(calls,stopped);assert.equal(received[0].positions[0].profit,-12345.67);
});
test('pending request cannot overlap; stop discards late results',async()=>{
 let calls=0,resolve,received=0;
 const feed=createMobileHttpFeed({intervalMs:5,load:()=>{calls++;return new Promise(r=>resolve=r);},receive:()=>received++,failed:()=>{},needed:()=>true});
 feed.start();feed.start();await wait(20);assert.equal(calls,1);feed.stop();resolve({account:{},positions:[]});await wait(10);assert.equal(received,0);
});
test('timeout aborts and retries; hidden document sends no requests',async()=>{
 let calls=0,failed=0,visible=false;
 const feed=createMobileHttpFeed({intervalMs:5,timeoutMs:8,visible:()=>visible,load:signal=>{calls++;return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('timeout'))));},receive:()=>{},failed:()=>failed++,needed:()=>true});
 feed.start();await wait(20);assert.equal(calls,0);visible=true;await wait(45);feed.stop();assert.ok(calls>=2);assert.ok(failed>=1);
});
