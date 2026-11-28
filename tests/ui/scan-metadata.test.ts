import assert from 'node:assert/strict';
import test from 'node:test';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { succeeded, notFound } from '../../src/contracts/results.js';
import { createWorkAffiliation, type WorkAffiliation } from '../../src/contracts/affiliation.js';
import type { StoredCitationGraph } from '../../src/contracts/storage.js';
import type { JournalMetric } from '../../src/contracts/metrics.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { createFieldSelection } from '../../src/ui/types.js';
import { missingInformation } from '../../src/ui/scan-needs.js';
import { metric, scanned } from './helpers.js';

const provenance = fixtureProvenance();
const institution = { institutionName: 'Existing University', countryCode: 'US', countryName: 'United States', rorId: null, rawText: null, isCorresponding: null, provenance };

test('明确零计数不依赖引用列表；保留旧 DOI、边、覆盖及已有被引数', async () => {
  const mock = createMockServices();
  const ref = fixtureItemRef();
  const identity = fixtureIdentity({ item: ref });
  const edge = { citingWork: identity, citedWork: fixtureIdentity({ doi: '10.1234/preserved' }), provenance, unresolved: false, unresolvedLabel: null };
  const coverage = [{ provider: 'mock', fetched: 1, exhausted: false, cursor: 'preserved-cursor', truncatedReason: 'budget' }];
  const graphs = new Map<string, StoredCitationGraph>([
    ['references', { identity, direction: 'references', counts: [], edges: [edge], coverage, schemaVersion: '1.3.1' }],
    ['citations', { identity, direction: 'citations', counts: [{ provider: 'mock', count: 20, fetchedAt: provenance.fetchedAt }], edges: [], coverage: [], schemaVersion: '1.3.1' }],
  ]);
  mock.services.identity.resolve = async () => succeeded(identity, provenance);
  mock.services.storage.resolveIdentity = async () => succeeded(identity, provenance);
  mock.services.storage.readCitationGraph = async (_id, direction) => succeeded(graphs.get(direction)!, provenance);
  mock.services.storage.writeCitationGraph = async graph => { graphs.set(graph.direction, graph); return succeeded({ status: 'written', writtenFields: [], reason: null, conflictPreview: null, undoToken: null }, provenance); };
  mock.services.citations.statistics = async () => succeeded({ work: identity, perSource: [], preferredSource: 'mock', citingWorks: 999, referencedWorks: 0, coCitations: null, sharedReferences: null }, provenance);
  mock.services.citations.fetchEdges = async () => { throw new Error('零计数不应依赖关系请求'); };
  const controller = createScanController({ services: mock.services, initialScope: { mode: 'selected_items', items: [ref], collection: null }, initialFields: createFieldSelection({ abstract: false, fulltext: false, metrics: false, affiliation: false, columns:{citing:false,referenced:true} }) });
  await controller.fillGaps();
  assert.equal(controller.state.rows[0]!.stored.citationCounts.referenced, 0);
  assert.equal(controller.state.rows[0]!.stored.citationCounts.citing, 20);
  assert.deepEqual(graphs.get('references')!.edges, [edge]);
  assert.deepEqual(graphs.get('references')!.coverage, coverage);
  assert.equal(controller.state.summary?.failed, 0);
});

test('非零计数先保存，引用关系请求失败不抹掉总数', async () => {
  const mock = createMockServices();
  const ref = fixtureItemRef();
  const identity = fixtureIdentity({ item: ref });
  const graphs = new Map<string, StoredCitationGraph>();
  mock.services.identity.resolve = async () => succeeded(identity, provenance);
  mock.services.storage.resolveIdentity = async () => succeeded(identity, provenance);
  mock.services.storage.readCitationGraph = async (_id, direction) => graphs.has(direction) ? succeeded(graphs.get(direction)!, provenance) : notFound();
  mock.services.storage.writeCitationGraph = async graph => { graphs.set(graph.direction, graph); return succeeded({ status: 'written', writtenFields: [], reason: null, conflictPreview: null, undoToken: null }, provenance); };
  mock.services.citations.statistics = async () => succeeded({ work: identity, perSource: [], preferredSource: 'mock', citingWorks: 7, referencedWorks: 0, coCitations: null, sharedReferences: null }, provenance);
  mock.services.citations.fetchEdges = async () => { assert.equal(graphs.get('citations')!.counts[0]!.count, 7, '先提交计数再抓关系'); return notFound([], '关系来源失败'); };
  const controller = createScanController({ services: mock.services, initialScope: { mode: 'selected_items', items: [ref], collection: null }, initialFields: createFieldSelection({ abstract: false, fulltext: false, metrics: false, affiliation: false }) });
  await controller.fillGaps();
  assert.equal(controller.state.rows[0]!.stored.citationCounts.citing, 7);
  assert.equal(controller.state.rows[0]!.stored.citationCounts.referenced, 0);
  assert.match(controller.state.summary!.items[0]!.messages.join(''), /计数已保存.*关系/);
});

test('断点续抓写入被判「未变化」时不再提示「断点与引文关系已保存」', async () => {
  const mock = createMockServices();
  const ref = fixtureItemRef();
  const identity = fixtureIdentity({ item: ref });
  const graphs = new Map<string, StoredCitationGraph>();
  mock.services.identity.resolve = async () => succeeded(identity, provenance);
  mock.services.storage.resolveIdentity = async () => succeeded(identity, provenance);
  mock.services.storage.readCitationGraph = async (_id, direction) => graphs.has(direction) ? succeeded(graphs.get(direction)!, provenance) : notFound();
  let writes = 0;
  mock.services.storage.writeCitationGraph = async graph => {
    writes += 1;
    graphs.set(graph.direction, graph);
    // 计数写入正常；关系写入被判「未变化」（断点续抓的常见情形）。
    const status = writes === 1 ? 'written' : 'skipped';
    return succeeded({ status, writtenFields: [], reason: status === 'skipped' ? '引文图未变化' : null, conflictPreview: null, undoToken: null }, provenance);
  };
  mock.services.citations.statistics = async () => succeeded({ work: identity, perSource: [], preferredSource: 'mock', citingWorks: 0, referencedWorks: 3, coCitations: null, sharedReferences: null }, provenance);
  mock.services.citations.fetchEdges = async () => succeeded({
    identity,
    direction: 'references' as const,
    edges: [{ citingWork: identity, citedWork: fixtureIdentity({ doi: '10.1234/resumed' }), provenance, unresolved: false, unresolvedLabel: null }],
    coverage: [],
    provenance,
    budgetReached: false,
  }, provenance);

  const controller = createScanController({
    services: mock.services,
    initialScope: { mode: 'selected_items', items: [ref], collection: null },
    initialFields: createFieldSelection({ abstract: false, fulltext: false, metrics: false, affiliation: false }),
  });
  await controller.fillGaps();

  const messages = controller.state.summary!.items[0]!.messages.join('；');
  assert.ok(!messages.includes('断点与引文关系已保存'), `不应再有断点提示：${messages}`);
  assert.equal(controller.state.rows[0]?.fieldMessages?.citations ?? '', '', '被引/参考文献列下也不应有该提示');
  assert.equal(graphs.get('references')?.edges.length, 1, '关系仍然写回');
  controller.dispose();
});

test('按表头左到右，摘要列挂起时尚未执行右侧元数据；停止不处理下一篇', async () => {
  const mock = createMockServices();
  const ref = fixtureItemRef();
  const identity = fixtureIdentity({ item: ref });
  const graphs = new Map<string, StoredCitationGraph>();
  let affiliation: WorkAffiliation | null = null;
  let metrics: JournalMetric[] = [];
  let release!: () => void;
  let reached!: () => void;
  const waiting = new Promise<void>(resolve => { reached = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  mock.services.identity.resolve = async item => succeeded({ ...identity, item }, provenance);
  mock.services.storage.resolveIdentity = async item => succeeded({ ...identity, item }, provenance);
  mock.services.identity.resolveJournal = async () => succeeded(identity.journal, provenance);
  mock.services.storage.readCitationGraph = async (_id, direction) => graphs.has(direction) ? succeeded(graphs.get(direction)!, provenance) : notFound();
  mock.services.storage.writeCitationGraph = async graph => { graphs.set(graph.direction, graph); return succeeded({ status: 'written', writtenFields: [], reason: null, conflictPreview: null, undoToken: null }, provenance); };
  mock.services.citations.statistics = async () => succeeded({ work: identity, perSource: [], preferredSource: 'mock', citingWorks: 0, referencedWorks: 0, coCitations: null, sharedReferences: null }, provenance);
  mock.services.storage.affiliations = { readAffiliation: async () => succeeded(affiliation, provenance), writeAffiliation: async (_ref, value) => { affiliation = value; return succeeded({ status: 'written', writtenFields: ['affiliation'], reason: null, conflictPreview: null, undoToken: null }, provenance); } };
  mock.services.affiliation.findAffiliation = async () => succeeded(createWorkAffiliation({ institutions: [institution], countries: ['US'] }), provenance);
  mock.services.storage.metrics = { readMetrics: async () => succeeded(metrics, provenance) };
  mock.services.metrics.lookupJournal = async () => succeeded([metric('jif', null, { value: 7 }), metric('jcr_quartile', 'Q1')], provenance);
  mock.services.storage.writeMetrics = async value => { metrics = value.metrics; return succeeded({ status: 'written', writtenFields: ['metrics'], reason: null, conflictPreview: null, undoToken: null }, provenance); };
  // 摘要列是第一列：它挂起时右侧的引文/机构/指标都还没执行。
  mock.services.abstract.findAbstract = async () => { reached(); await gate; return notFound([], '摘要不可用'); };
  const controller = createScanController({ services: mock.services, initialScope: { mode: 'selected_items', items: [ref, { ...ref, itemKey: 'SECOND' }], collection: null }, initialFields: createFieldSelection({}) });
  const running = controller.fillGaps();
  await waiting;
  const row = controller.state.rows[0]!;
  assert.equal(row.stored.citationCounts.referenced, null);
  assert.equal(row.stored.affiliation,null);
  assert.equal(row.stored.metrics.length,0);
  assert.deepEqual(controller.state.activeFields, ['abstract']);
  assert.match(controller.state.progress.currentLabel ?? '', /摘要/);
  assert.equal(controller.state.progress.completed, 0, '篇数与字段进度分开');
  controller.cancel();
  release();
  await running;
  assert.equal(controller.state.phase, 'cancelled');
  assert.equal(controller.state.rows.length, 1, '停止后不处理第二篇');
  assert.equal(controller.state.rows[0]!.stored.citationCounts.referenced, null);
});

test('一个元数据字段抛错不阻断后续字段，具体失败显示在该字段', async () => {
  const mock = createMockServices();
  const ref = fixtureItemRef();
  mock.services.citations.statistics = async () => { throw new Error('引文来源超时'); };
  let institutionCalls = 0;
  mock.services.affiliation.findAffiliation = async () => { institutionCalls++; return notFound([], '机构未找到'); };
  mock.services.metrics.lookupJournal = async () => notFound([], '未配置 IF/分区数据源');
  const controller = createScanController({ services: mock.services, initialScope: { mode: 'selected_items', items: [ref], collection: null }, initialFields: createFieldSelection({ abstract: false, fulltext: false }) });
  await controller.fillGaps();
  assert.equal(institutionCalls, 2);
  assert.equal(controller.state.summary?.failed, 1);
  assert.match(controller.state.summary!.items[0]!.messages.join(''), /引文来源超时/);
  assert.match(controller.state.rows[0]!.fieldMessages?.metrics ?? '', /未配置/);
});

test('待补信息包含被引/参考/国家/机构/分区，真实零值不算缺失', () => {
  const row = scanned({ existingAbstract: 'Existing abstract', localFulltext: true });
  assert.deepEqual(missingInformation(row, createFieldSelection()), ['keywords', 'citations', 'affiliation', 'metrics']);
  row.stored.citationCounts = { citing: 0, referenced: 0 };
  row.stored.affiliation = createWorkAffiliation({ institutions: [institution], countries: ['US'] });
  row.stored.metrics = [metric('jif', null, { value: 0 }), metric('jcr_quartile', 'Q1')];
  assert.deepEqual(missingInformation(row, createFieldSelection()), ['keywords', 'metrics'], '已有 JCR 不代表中科院体系已经齐全；关键词仍未查询');
  row.stored.metrics.push(metric('cas_major', '1区'), metric('cas_minor', '1区'));
  assert.deepEqual(missingInformation(row, createFieldSelection()), ['keywords']);
  row.existingKeywords = ['SERS'];
  assert.deepEqual(missingInformation(row, createFieldSelection()), [], '关键词标签已有就不再查询');
  row.stored.affiliation.institutions[0] = { ...institution, countryCode: null, countryName: null };
  row.stored.affiliation.countries = [];
  assert.deepEqual(missingInformation(row, createFieldSelection()), ['affiliation']);
});

test('补全后半部分信息：补机构/国家/分区，只抓缺失引文方向并保留已有 IF 与零参考数', async () => {
  const mock = createMockServices();
  const ref = fixtureItemRef();
  const identity = fixtureIdentity({ item: ref });
  let affiliation: WorkAffiliation | null = createWorkAffiliation({ institutions: [{ ...institution, countryCode: null, countryName: null }] });
  let metrics: JournalMetric[] = [metric('jif', null, { value: 7 })];
  const graphs = new Map<string, StoredCitationGraph>();
  graphs.set('references', { identity, direction: 'references', edges: [], counts: [{ provider: 'mock', count: 0, fetchedAt: provenance.fetchedAt }], coverage: [], schemaVersion: '1.0.0' });
  const fetched: string[] = [];
  let metricQueries = 0;
  mock.services.identity.resolve = async () => succeeded(identity, provenance);
  mock.services.storage.resolveIdentity = async () => succeeded(identity, provenance);
  mock.services.identity.resolveJournal = async () => succeeded(identity.journal, provenance);
  mock.services.storage.readCitationGraph = async (_id, direction) => graphs.has(direction) ? succeeded(graphs.get(direction)!, provenance) : notFound();
  mock.services.storage.writeCitationGraph = async graph => { graphs.set(graph.direction, graph); return succeeded({ status: 'written', writtenFields: ['citations'], reason: null, conflictPreview: null, undoToken: null }, provenance); };
  mock.services.citations.statistics = async () => succeeded({ work: identity, perSource: [], preferredSource: 'mock', citingWorks: 7, referencedWorks: 0, coCitations: null, sharedReferences: null }, provenance);
  mock.services.citations.fetchEdges = async (_id, direction) => { fetched.push(direction); return succeeded({ identity, direction, edges: [], coverage: [{ provider: 'mock', fetched: 0, exhausted: true, cursor: null, truncatedReason: null }], budgetReached: false, provenance }, provenance); };
  mock.services.storage.affiliations = {
    readAffiliation: async () => succeeded(affiliation, provenance),
    writeAffiliation: async (_ref, value) => { affiliation = value; return succeeded({ status: 'written', writtenFields: ['affiliation'], reason: null, conflictPreview: null, undoToken: null }, provenance); },
  };
  mock.services.affiliation.findAffiliation = async () => succeeded(createWorkAffiliation({ institutions: [institution], countries: ['US'] }), provenance);
  mock.services.storage.metrics = { readMetrics: async () => succeeded(metrics, provenance) };
  mock.services.metrics.lookupJournal = async () => { metricQueries++; return succeeded([metric('jif', null, { value: 99 }), metric('jcr_quartile', 'Q1')], provenance); };
  mock.services.storage.writeMetrics = async value => { metrics = value.metrics; return succeeded({ status: 'written', writtenFields: ['metrics'], reason: null, conflictPreview: null, undoToken: null }, provenance); };
  const controller = createScanController({ services: mock.services, initialScope: { mode: 'selected_items', items: [ref], collection: null }, initialFields: createFieldSelection({ abstract: false, fulltext: false }), journalCache: { freshMetrics: async () => [metric('jif', null, { value: 7 })] } });
  await controller.refreshLocal();
  await controller.fillGaps();
  assert.deepEqual(fetched, ['citations']);
  assert.equal(metricQueries, 2, 'Top和分区分别检查，已有IF不重查');
  const row = controller.state.rows[0]!;
  assert.equal(row.stored.citationCounts.citing, 7);
  assert.equal(row.stored.citationCounts.referenced, 0);
  assert.ok(row.stored.affiliation?.countries.includes('US'),'国家列独立补齐，机构原有字段保持原样');
  assert.equal(row.stored.metrics.find(value => value.system === 'jif')?.value, 7);
  assert.equal(row.stored.metrics.find(value => value.system === 'jcr_quartile')?.quartile, 'Q1');
});
