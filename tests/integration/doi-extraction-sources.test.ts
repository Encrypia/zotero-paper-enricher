import assert from 'node:assert/strict';
import test from 'node:test';
import {extractDoiCandidates,harvestIdentifiers} from '../../src/modules/storage/index.js';
import {referenceDois} from '../../src/app/reference-layout.js';
import {numberedReferenceDois} from '../../src/app/adapters/reference-order.js';

test('身份、布局与编号提取共用规则，括号DOI与外层引文标点保持一致',()=>{
 for(const doi of ['10.1016/0034-4257(93)90012-m','10.3964/j.issn.1000-0593(2021)01-0032-07','10.1016/0250-6874(83)85036-7','10.1016/s0022-2860(99)00226-4','10.1016/s0030-4018(98)00240-5','10.1016/s0006-3495(99)77219-x','10.1016/s0925-4005(03)00345-9','10.1016/0250-6874(82)80008-5','10.1000/abc(def)']){
  const text=`(https://doi.org/${doi}).`;
  assert.deepEqual(extractDoiCandidates(text),[doi]);
  assert.deepEqual(referenceDois(text),[doi]);
  assert.deepEqual(numberedReferenceDois(`References\n1. Author. ${text}`),[doi]);
  assert.deepEqual(harvestIdentifiers({fields:{DOI:doi,url:`https://doi.org/${doi}`,extra:`DOI: ${doi}`}}).conflicts,[]);
 }
});

test('合法内部分号不截断，中文分隔与尾部分号清理，真正不同DOI仍冲突',()=>{
 const doi='10.1000/abc;2-x';
 assert.deepEqual(referenceDois(`DOI: ${doi}；`),[doi]);
 assert.deepEqual(referenceDois(`${doi};`),[doi]);
 assert.deepEqual(referenceDois(`${doi}，10.1000/other。`),[doi,'10.1000/other']);
 assert.equal(harvestIdentifiers({fields:{DOI:doi,url:'https://doi.org/10.1000/other'}}).conflicts.length,1);
 assert.deepEqual(numberedReferenceDois('References\n1. DOI: 10.1000/first and 10.1000/second'),[null]);
});
