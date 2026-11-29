import assert from 'node:assert/strict';import test from 'node:test';
import {assessDoi,doiIssueOf,looksLikeTestItem,identityIssueReason} from '../../src/contracts/identity.js';

test('示例/测试 DOI 与普通 DOI 的判定',()=>{
 assert.equal(assessDoi('https://doi.org/10.1000/zoterotest').validity,'placeholder');
 assert.equal(assessDoi('10.5555/xyz').validity,'placeholder');
 assert.equal(assessDoi('10.0000/whatever').validity,'placeholder');
 assert.equal(assessDoi('10.1234/test-item').validity,'placeholder');
 assert.equal(assessDoi('10.1234/example-item').validity,'valid','example 字样不单独判为示例，避免误伤');
 assert.equal(assessDoi('10.1234/example.2026').validity,'valid');
 assert.equal(assessDoi('10.1016/j.optcom.2010.03.002').validity,'valid');
 assert.equal(assessDoi('10.12345/abc').validity,'valid');
 assert.equal(assessDoi('not-a-doi').validity,'malformed');
 assert.equal(assessDoi('').validity,'missing');
 assert.equal(assessDoi(null).validity,'missing');
 assert.equal(assessDoi('DOI: 10.1000/ZoteroTest').normalized,'10.1000/zoterotest');
});

test('明显测试条目按题名识别，真实题名不误判',()=>{
 assert.equal(looksLikeTestItem('Connector API self-test item'),true);
 assert.equal(looksLikeTestItem('测试条目'),true);
 assert.equal(looksLikeTestItem('Surface plasmon resonance imaging of single cells'),false);
 assert.equal(doiIssueOf({doi:null,title:'Connector API self-test item'}),'placeholder');
 assert.equal(doiIssueOf({doi:'10.1016/j.optcom.2010.03.002',title:'Real article'}),null);
 assert.equal(doiIssueOf({doi:null,title:'中文期刊论文'}),null);
});

test('跳过原因可直接展示',()=>{
 assert.match(identityIssueReason('placeholder'),/示例|测试/);
 assert.match(identityIssueReason('malformed'),/格式/);
 assert.match(identityIssueReason('unresolvable'),/缓存/);
});
