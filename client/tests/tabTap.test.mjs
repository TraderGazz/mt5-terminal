import test from 'node:test';
import assert from 'node:assert/strict';
import {createTabTap} from '../src/lib/tabTap.ts';
const point=(extra={})=>({pointerId:1,pointerType:'touch',isPrimary:true,clientX:10,clientY:20,...extra});
test('short touch activates without click and suppresses only the duplicate pointer click',()=>{
 const t=createTabTap();t.start('/history',point(),0);
 assert.equal(t.finish('/history',point(),100),true);
 assert.equal(t.ignoreClick('/history',0,110),false); // keyboard stays native
 assert.equal(t.ignoreClick('/history',1,110),true);
 assert.equal(t.ignoreClick('/history',1,120),false);
});
test('scroll, long hold, cancellation, wrong pointer and wrong tab never activate',()=>{
 const t=createTabTap();t.start('/history',point(),0);t.move(point({clientY:50}));assert.equal(t.finish('/history',point(),100),false);
 t.start('/history',point(),0);assert.equal(t.finish('/history',point(),800),false);
 t.start('/history',point(),0);t.cancel();assert.equal(t.finish('/history',point(),100),false);
 t.start('/history',point(),0);assert.equal(t.finish('/trade',point(),100),false);
 t.start('/history',point(),0);assert.equal(t.finish('/history',point({pointerId:2}),100),false);
 t.start('/history',point(),0);assert.equal(t.finish('/history',point({clientX:40}),100),false);
});
test('mouse and secondary touch stay native; duplicate suppression expires',()=>{
 const t=createTabTap();t.start('/history',point({pointerType:'mouse'}),0);assert.equal(t.finish('/history',point({pointerType:'mouse'}),100),false);
 t.start('/history',point({isPrimary:false}),0);assert.equal(t.finish('/history',point(),100),false);
 t.start('/history',point(),0);assert.equal(t.finish('/history',point(),100),true);
 assert.equal(t.ignoreClick('/settings',1,110),false);assert.equal(t.ignoreClick('/history',1,801),false);
});
