import { succeeded } from '../../src/contracts/results.js';
import { fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { createFieldSelection } from '../../src/ui/types.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveMetrics } from '../../src/app/live-metrics.js';
import { createTopResolver } from '../../src/modules/metrics/index.js';
import { createMockServices, createMockJobContext } from '../../src/contracts/mocks/index.js';
import { fixtureIdentity } from '../../src/contracts/mocks/fixtures.js';
import type { CustomHttpSource } from '../../src/contracts/settings.js';
import { metric } from '../ui/helpers.js';

test('指标缺来源明确提示；保存来源后同一服务立即生效，并从凭据存储接线', async () => {
  const mock = createMockServices();
  let enabled = false;
  let calls = 0;
  const source: CustomHttpSource = { id: 'test-if', label: 'Test IF', moduleId: 'metrics', field: 'if', urlTemplate: 'https://example.invalid/metrics?issn={issn}', method: 'GET', headers: { 'X-Test': '$credential' }, credentialRef: 'fixture-ref', responsePath: 'data', timeoutMs: 1000, enabled: true, order: 0 };
  const journal = { ...fixtureIdentity().journal, issn: '1234-5679' };
  const service = createLiveMetrics({ sources: field => enabled && field === 'if' ? [source] : [], settings: mock.services.settings, top: createTopResolver(), resolveCredential: async () => 'synthetic-fixture-value', http: { getJson: async () => { throw new Error('此测试使用 request'); }, request: async (url, options) => { calls++; assert.equal(options?.headers?.['X-Test'], 'synthetic-fixture-value'); return { url, status: 200, headers: {}, body: JSON.stringify({ data: [{ issn: journal.issn, system: 'jif', metric_year: 2025, value: 7 }] }) }; } } });
  const empty = await service.lookupJournal(journal, [2025], createMockJobContext());
  assert.equal(empty.status, 'not_found');
  assert.match(empty.note ?? '', /未配置IF数据源/);
  assert.match(empty.note ?? '', /未配置分区数据源/);
  assert.equal(calls, 0);
  enabled = true;
  const found = await service.lookupJournal(journal, [2025], createMockJobContext());
  assert.equal(found.value?.find(value => value.system === 'jif')?.value, 7);
  assert.equal(found.status, 'partial', 'IF 成功不等于分区已配置');
  assert.match(found.note ?? '', /未配置分区/);
  assert.equal(calls, 1);
  enabled = false;
  assert.equal((await service.lookupJournal(journal, [2025], createMockJobContext())).value, null);
  assert.equal(calls, 1, '删除来源立即生效');
});

test('已有 JCR/IF 时仅调用中科院体系接口，真实零值也视为已知', async () => {
  const mock = createMockServices();
  const journal = { ...fixtureIdentity().journal, issn: '1234-5679' };
  const metrics = [metric('jif', null, { journal, value: 0 }), metric('jcr_quartile', 'Q1', { journal })];
  const provider = (id: string, metricSystems: CustomHttpSource['metricSystems']): CustomHttpSource => ({ id, label: id, metricSystems, moduleId: 'metrics', field: 'partition', urlTemplate: `https://example.invalid/${id}?issn={issn}`, method: 'GET', headers: {}, credentialRef: null, responsePath: 'data', timeoutMs: 1000, enabled: true, order: 0 });
  const calls: string[] = [];
  const service = createLiveMetrics({ sources: field => field === 'partition' ? [provider('jcr', ['jcr_quartile']), provider('cas', ['cas_major', 'cas_minor'])] : [], settings: mock.services.settings, top: createTopResolver(), resolveCredential: async () => null,
    cache: { list: async () => [], read: async () => ({ journalKey: journal.issn, journal, metrics, schemaVersion: '1.3.3' }), freshMetrics: async () => metrics },
    http: { getJson: async () => { throw new Error('仅使用 request'); }, request: async url => { calls.push(url); return { url, status: 200, headers: {}, body: JSON.stringify({ data: ['cas_major', 'cas_minor'].map(system => ({ issn: journal.issn, system, quartile: '1区', metric_year: 2025 })) }) }; } },
  });
  const result = await service.lookupJournal(journal, [], createMockJobContext());
  assert.equal(calls.length, 1);
  assert.match(calls[0]!, /\/cas\?/);
  assert.equal(result.value?.find(value => value.system === 'jif')?.value, 0);
  assert.equal(result.value?.find(value => value.system === 'jcr_quartile')?.quartile, 'Q1');
});

test('表头关闭 Top 后，指标服务的自动缓存也不能顺带保存 Top', async () => {
  const mock=createMockServices();const journal={...fixtureIdentity().journal,issn:'1234-5679'};
  const writes: import('../../src/contracts/metrics.js').JournalMetric[][]=[];
  const source:CustomHttpSource={id:'if',label:'IF',moduleId:'metrics',field:'if',urlTemplate:'https://example.invalid/if?issn={issn}',method:'GET',headers:{},credentialRef:null,responsePath:'data',timeoutMs:1000,enabled:true,order:0};
  mock.services.storage.writeMetrics=async value=>{writes.push([...value.metrics]);return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},fixtureProvenance());};
  const service=createLiveMetrics({sources:field=>field==='if'?[source]:[],settings:mock.services.settings,storage:mock.services.storage,top:createTopResolver({userTop:[{issn:journal.issn,issnL:null,title:journal.title}]}),resolveCredential:async()=>null,http:{getJson:async()=>{throw new Error('request only')},request:async url=>({url,status:200,headers:{},body:JSON.stringify({data:[{issn:journal.issn,system:'jif',value:7,metric_year:2025,top:true}]})})}});
  const ctx={...createMockJobContext(),paperEnricherColumns:createFieldSelection({abstract:false,fulltext:false,citations:false,affiliation:false,metrics:true,columns:{top:false,quartile:false,impactFactor:true}})};
  await service.lookupJournal(journal,[],ctx,{systems:['jif']});
  assert.equal(writes.length,1);assert.equal(writes[0]!.length,1);
  assert.equal(writes[0]![0]!.system,'jif');assert.equal(writes[0]![0]!.topJournal,null);
});

