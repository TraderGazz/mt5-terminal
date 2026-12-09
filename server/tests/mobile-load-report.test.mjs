import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const source=await readFile(new URL('../../client/src/lib/loadReport.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
const exports={};new Function('exports',compiled)(exports);
test('load report separates network and app stages and never includes URL tokens or external requests',()=>{
 const entries={navigation:[{startTime:0,domainLookupStart:1,domainLookupEnd:11,secureConnectionStart:12,connectEnd:40,responseStart:100,responseEnd:120}],mark:[{name:'terminal:bootstrap',startTime:121},{name:'terminal:module',startTime:2000},{name:'terminal:ready',startTime:2100}],resource:[{name:'https://example.test/api/positions?token=private-token',duration:15000,transferSize:1000},{name:'https://example.test/mobile/assets/index.js',duration:400,transferSize:20000},{name:'https://external.test/private',duration:30000,transferSize:1000}]};
 const text=exports.buildLoadReport({getEntriesByType:type=>entries[type]||[]},{origin:'https://example.test',host:'example.test',pathname:'/mobile/'},'Safari iPhone',true);
 const report=JSON.parse(text);assert.equal(report.html.dnsMs,10);assert.equal(report.html.firstByteMs,100);assert.equal(report.marks['terminal:module'],2000);assert.equal(report.slowestRequests[0].ms,15000);
 assert.ok(!text.includes('private-token'));assert.ok(!text.includes('external.test'));assert.equal(report.standalone,true);
});
