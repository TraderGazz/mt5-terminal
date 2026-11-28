import test from 'node:test';
import assert from 'node:assert/strict';
import {allocateCapturedMargin} from '../services/site-margin-allocation.js';
test('captured local margin shares preserve aggregate to the kopeck',()=>{
 const saved={payload:{brokerAccount:{margin:100.01}}};
 const positions=[1,2,3].map(original_ticket=>({original_ticket,model:{raw:{symbol:'EURUSDrfd',volume:1}}}));
 assert.deepEqual(allocateCapturedMargin(saved,positions),{'1':33.33,'2':33.33,'3':33.35});
 positions[2].model.raw.volume=2;
 assert.deepEqual(allocateCapturedMargin(saved,positions),{'1':25,'2':25,'3':50.01});
});
