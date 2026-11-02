import test from 'node:test';import assert from 'node:assert/strict';
import {referenceOrderDraft,moveReference,placeReference,clearReferenceSlot,validateReferenceOrder,knownReferenceDois} from '../../src/ui/reference-order.js';
import {fixtureIdentity,fixtureProvenance} from '../../src/contracts/mocks/index.js';import type {StoredCitationGraph} from '../../src/contracts/storage.js';
const graph=():StoredCitationGraph=>({identity:fixtureIdentity(),direction:'references',edges:[],counts:[{provider:'crossref',count:4,fetchedAt:'2026-11-02T00:00:00Z'}],coverage:[],schemaVersion:'1.3.8',referenceDoiList:['10.1000/a',null,null,null],unpositionedDois:['10.1000/b','10.1000/c'],referenceOrderConfirmed:false});
test('已定位位置和未知 DOI 空编号保留，未定位 DOI 单独列出供手动补入',()=>{
 const g=graph(),draft=referenceOrderDraft(g);assert.deepEqual(draft,{slots:['10.1000/a',null,null,null],unplaced:['10.1000/b','10.1000/c']});assert.equal(g.referenceDoiList?.[1],null);validateReferenceOrder(g,draft);
 placeReference(draft,0,1);placeReference(draft,0,2);
 moveReference(draft,2,0);assert.deepEqual(draft.slots,['10.1000/c','10.1000/a','10.1000/b',null]);clearReferenceSlot(draft,1);assert.deepEqual(draft.unplaced,['10.1000/a']);placeReference(draft,0,3);assert.equal(draft.slots[3],'10.1000/a');validateReferenceOrder(g,draft);
});
test('清空编号不删除 DOI，删除空位、插入空位后集合仍完整',()=>{
 const g=graph(),draft=referenceOrderDraft(g);clearReferenceSlot(draft,0);clearReferenceSlot(draft,0);draft.slots.push(null);assert.deepEqual(new Set([...draft.slots,...draft.unplaced].filter(Boolean)),knownReferenceDois(g));placeReference(draft,0,0);validateReferenceOrder(g,draft);assert.throws(()=>moveReference(draft,0,99),/编号/);
});
test('阻止丢失或添加 DOI，并保护全空位置与未编号池的异常确认',()=>{
 const g=graph(),draft=referenceOrderDraft(g);draft.slots[0]=null;assert.throws(()=>validateReferenceOrder(g,draft),/丢失/);draft.slots[0]='10.1000/new';assert.throws(()=>validateReferenceOrder(g,draft),/添加/);
 assert.throws(()=>validateReferenceOrder(g,{slots:[null,null],unplaced:['10.1000/a','10.1000/b','10.1000/c']}),/至少/);
});
test('自动已确认的部分排序再次打开，补空位不移动其他已识别编号',()=>{
 const g=graph();g.referenceOrderConfirmed=true;g.referenceDoiList=['10.1000/a',null,'10.1000/c',null];g.unpositionedDois=['10.1000/b'];
 const draft=referenceOrderDraft(g);assert.deepEqual(draft.slots,g.referenceDoiList);assert.deepEqual(draft.unplaced,['10.1000/b']);placeReference(draft,0,1);assert.deepEqual(draft.slots,['10.1000/a','10.1000/b','10.1000/c',null]);assert.deepEqual(g.referenceDoiList,['10.1000/a',null,'10.1000/c',null]);validateReferenceOrder(g,draft);
});
test('没有来源计数时仍读取边中的DOI，API超出编号的记录保留未编号池',()=>{
 const g=graph();g.counts=[];g.referenceDoiList=['10.1000/a'];g.edges=[{citingWork:g.identity,citedWork:fixtureIdentity({doi:'10.1000/d'}),provenance:fixtureProvenance(),unresolved:false,unresolvedLabel:null}];const draft=referenceOrderDraft(g);assert.equal(draft.slots.length,4);validateReferenceOrder(g,draft);
 g.counts=[{provider:'crossref',count:1,fetchedAt:'2026-11-02T00:00:00Z'}];const short=referenceOrderDraft(g);assert.equal(short.slots.length,1);assert.equal(short.unplaced.length,3);validateReferenceOrder(g,short);
});
