import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createMobileTrace} from '../services/mobile-trace.js';
test('mobile timing collection requires auth and logs only bounded allowlisted metrics',async()=>{
 const entries=[],app=express();app.use(express.json({limit:'8kb'}));
 app.post('/trace',(q,r,n)=>q.headers.authorization==='Bearer test'?n():r.sendStatus(401),createMobileTrace({log:e=>entries.push(e)}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const url='http://127.0.0.1:'+server.address().port+'/trace';
 const event={phase:'tap',route:'/history',ms:123,password:'never log',token:'never log',email:'never log'};
 const post=(body,auth=true)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer test'}:{})},body:JSON.stringify(body)});
 try{
  const body={trace:'0123456789abcdef',events:[event]};
  assert.equal((await post(body,false)).status,401);assert.equal(entries.length,0);
  assert.equal((await post(body)).status,204);assert.deepEqual(entries,[{trace:body.trace,events:[{phase:'tap',route:'/history',ms:123}]}]);
  assert.equal((await post({...body,events:[{...event,route:'/history?token=secret'}]})).status,400);
  assert.equal((await post({...body,events:[{...event,elapsed:-1}]})).status,400);
  assert.equal((await post({...body,events:Array(21).fill(event)})).status,400);
  assert.equal((await post({...body,trace:'unbounded'.repeat(100)})).status,400);
  assert.equal(entries.length,1);
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
test('timing collection has a bounded global rate and recovers in the next minute',()=>{
 let time=60000,logged=0;const handler=createMobileTrace({now:()=>time,log:()=>logged++});
 const req={body:{trace:'0123456789abcdef',events:[{phase:'route',route:'/history',ms:0}]}},res={sendStatus(code){return code;}};
 for(let i=0;i<120;i++)assert.equal(handler(req,res),undefined);
 assert.equal(handler(req,res),429);assert.equal(logged,120);
 time+=60000;handler(req,res);assert.equal(logged,121);
});

test('boot connection timings and request stages retain only numeric metrics',()=>{
 let entry;const handler=createMobileTrace({log:e=>entry=e});
 const body={trace:'0123456789abcdef',events:[{phase:'nav-tls',route:'/trade',ms:11120,elapsed:10000},{phase:'data-error',route:'/trade',ms:23120,elapsed:12000,request:3,password:'discard'}]};
 let status;handler({body},{sendStatus:s=>status=s});assert.equal(status,204);
 assert.equal(entry.events[0].elapsed,10000);assert.equal(entry.events[1].request,3);assert.equal(entry.events[1].password,undefined);
});
