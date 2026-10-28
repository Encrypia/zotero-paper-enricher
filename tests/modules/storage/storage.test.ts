import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Provenance } from '../../../src/contracts/provenance.js';
import { isValidProviderResult, type ProviderResult } from '../../../src/contracts/results.js';
import type { StoredCitationGraph, StoredMetricSet, StoredNoteSet } from '../../../src/contracts/storage.js';
import { FieldOwnershipError } from '../../../src/modules/storage/guards.js';
import type { StoredAbstract } from '../../../src/contracts/storage.js';
import { ABSTRACT_TEXT, ITEM_KEY, LIBRARY, metricFixture, metricSet, noteFixture, provenance, seedItem, setup } from './helpers.js';

const ITEM = { libraryId: LIBRARY, itemKey: ITEM_KEY };

describe('摘要读取', () => {
  it('缺失摘要读取为 null，而不是空串或 0', async () => {
    const { storage, ctx } = setup();
    const result = await storage.readAbstract(ITEM, ctx);
    assert.equal(result.status, 'success');
    assert.equal(result.value?.text, null);
    assert.equal(result.value?.provenance, null);
  });

  it('条目不存在返回 notFound', async () => {
    const { storage, ctx } = setup();
    const result = await storage.readAbstract({ libraryId: LIBRARY, itemKey: 'MISSING' }, ctx);
    assert.equal(result.status, 'not_found');
  });
});

describe('摘要写入', () => {
  it('写前重查通过后写入 abstractNote，并留下完整审计字段', async () => {
    const { storage, zotero, ctx } = setup({ serviceOptions: { audit: { actor: 'user', clientId: 'client-9' } } });
    const result = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    assert.equal(result.status, 'success');
    assert.equal(result.value?.status, 'written');
    assert.deepEqual(result.value?.writtenFields, ['abstractNote']);
    assert.ok(result.value?.undoToken);
    assert.equal(zotero.readRecord(ITEM)?.fields.abstractNote, ABSTRACT_TEXT);

    const history = await storage.history(ITEM, ctx);
    assert.equal(history.status, 'success');
    const entry = history.value?.[0];
    assert.equal(entry?.action, 'write_abstract');
    assert.equal(entry?.field, 'abstractNote');
    assert.equal(entry?.previousValue, null);
    assert.equal(entry?.newValue, ABSTRACT_TEXT);
    assert.equal(entry?.actor, 'user');
    assert.equal(entry?.clientId, 'client-9');
    assert.equal(entry?.requestId, ctx.jobId);
    assert.ok(entry?.operationId);
    assert.equal(entry?.undoToken, result.value?.undoToken);
  });

  it('重复写入相同内容返回 skipped，不产生第二次写入', async () => {
    const { storage, zotero, ctx } = setup();
    await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    const writesAfterFirst = zotero.writes.length;
    const again = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: ABSTRACT_TEXT, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    assert.equal(again.value?.status, 'skipped');
    assert.match(again.value?.reason ?? '', /相同/);
    assert.equal(zotero.writes.length, writesAfterFirst);
  });

  it('用户并发编辑：写前值已变化时返回 conflict 并给出预览', async () => {
    const { storage, zotero, ctx } = setup();
    zotero.setFieldValue(ITEM, 'abstractNote', '用户在预览后自己写下的摘要内容，长度也足够，但不应被覆盖。');
    const result = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: true },
      ctx,
    );
    assert.equal(result.value?.status, 'conflict');
    assert.match(result.value?.conflictPreview ?? '', /当前值/);
    assert.match(result.value?.conflictPreview ?? '', /拟写入/);
    assert.equal(result.value?.undoToken, null);
    assert.equal(zotero.writes.length, 0);
    assert.match(zotero.readRecord(ITEM)?.fields.abstractNote ?? '', /用户/);
  });

  it('已有摘要：未确认时保留原值，确认后才允许覆盖', async () => {
    const existing = '用户已经存在的摘要内容，长度足够，默认不允许自动覆盖。';
    const { storage, ctx } = setup({ items: [seedItem({ fields: { abstractNote: existing } })] });
    const skipped = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: existing, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    assert.equal(skipped.value?.status, 'skipped');
    assert.match(skipped.value?.reason ?? '', /保留原值/);

    const confirmed = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: existing, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: true },
      ctx,
    );
    assert.equal(confirmed.value?.status, 'written');
  });

  it('短于 40 字符的候选摘要不写入', async () => {
    const { storage, ctx } = setup();
    const result = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: '太短', provenance: provenance(), userConfirmed: false },
      ctx,
    );
    assert.equal(result.value?.status, 'skipped');
    assert.match(result.value?.reason ?? '', /40/);
  });

  it('用户确认的手动摘要允许None及单字符，真实写入abstractNote', async () => {
    for (const text of ['None','无']) {
      const {storage,zotero,ctx}=setup();
      const result=await storage.writeAbstract({item:ITEM,expectedCurrentValue:null,text,provenance:provenance({method:'manual-paste'}),userConfirmed:true},ctx);
      assert.equal(result.value?.status,'written');
      assert.equal(zotero.readRecord(ITEM)?.fields.abstractNote,text);
    }
  });

  it('只读文库返回 denied，且不调用任何写入', async () => {
    const { storage, zotero, ctx } = setup({ readOnlyLibraryIds: [LIBRARY] });
    const result = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    assert.equal(result.value?.status, 'denied');
    assert.match(result.value?.reason ?? '', /只读/);
    assert.equal(zotero.writes.length, 0);
  });

  it('来源 DOI 与条目不一致时按 identity_mismatch 拒绝', async () => {
    const { storage, zotero, ctx } = setup();
    const result = await storage.writeAbstract(
      {
        item: ITEM,
        expectedCurrentValue: null,
        text: ABSTRACT_TEXT,
        provenance: provenance({ sourceUrl: 'https://doi.org/10.9999/other' }),
        userConfirmed: false,
      },
      ctx,
    );
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'identity_mismatch');
    assert.equal(zotero.writes.length, 0);
  });

  it('条目标识冲突时拒绝写入摘要', async () => {
    const { storage, ctx } = setup({
      items: [seedItem({ fields: { DOI: '10.1000/abc', extra: 'DOI: 10.9999/xyz' } })],
    });
    const result = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'identity_mismatch');
  });

  it('取消后立即返回 cancelled', async () => {
    const { storage, ctx } = setup();
    ctx.cancel();
    const read = await storage.readAbstract(ITEM, ctx);
    assert.equal(read.status, 'cancelled');
    const write = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    assert.equal(write.status, 'cancelled');
  });
});

describe('AI 简记', () => {
  it('简记只进插件存储，不覆盖摘要，重复写入幂等', async () => {
    const { storage, zotero, ctx } = setup();
    await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    const note = noteFixture();
    const first = await storage.writeNote(ITEM, note, ctx);
    assert.equal(first.value?.status, 'written');
    assert.equal(zotero.readRecord(ITEM)?.fields.abstractNote, ABSTRACT_TEXT);

    const notes = await storage.readNotes(ITEM, ctx);
    assert.equal(notes.status, 'success');
    assert.equal(notes.value?.variants.length, 1);
    const variant = notes.value?.variants[0];
    assert.ok(variant && 'variant' in variant);
    assert.equal(variant.variant, 'ai_generated');
    assert.equal(variant.editedAt, null);
    assert.equal(variant.note.oneLine, note.oneLine);

    const second = await storage.writeNote(ITEM, note, ctx);
    assert.equal(second.value?.status, 'skipped');
    assert.equal((await storage.readNotes(ITEM, ctx)).value?.variants.length, 1);
  });

  it('旧记录里的裸 AiNote 读取时包装为 ai_generated，写入后仍保留', async () => {
    const { storage, backend, ctx } = setup();
    const key = `${LIBRARY}/${ITEM_KEY}`;
    await backend.putRecord({
      kind: 'ai_note',
      key,
      schemaVersion: '1.0.0',
      payload: {
        item: ITEM,
        variants: [noteFixture({ oneLine: '旧版裸简记' })],
        schemaVersion: '1.0.0',
      },
      updatedAt: '2026-01-02T03:04:05.000Z',
    });

    const legacy = await storage.readNotes(ITEM, ctx);
    const legacyVariant = legacy.value?.variants[0];
    assert.ok(legacyVariant && 'variant' in legacyVariant);
    assert.equal(legacyVariant.variant, 'ai_generated');
    assert.equal(legacyVariant.note.oneLine, '旧版裸简记');

    const written = await storage.writeNote(
      ITEM,
      noteFixture({ oneLine: '新版简记', materialHash: 'c'.repeat(64) }),
      ctx,
    );
    assert.equal(written.value?.status, 'written');
    const stored = await backend.getRecord('ai_note', key);
    const payload = stored?.payload as StoredNoteSet;
    assert.equal(payload.variants.length, 2);
    for (const entry of payload.variants) assert.ok('variant' in entry && 'note' in entry);
  });

  it('用户编辑版不会被 AI 生成版覆盖', async () => {
    const { storage, backend, ctx } = setup();
    const key = `${LIBRARY}/${ITEM_KEY}`;
    const userNote = noteFixture({ oneLine: '用户改过的简记' });
    await backend.putRecord({
      kind: 'ai_note',
      key,
      schemaVersion: '1.0.0',
      payload: {
        item: ITEM,
        variants: [{ variant: 'user_edited', note: userNote, editedAt: '2026-01-02T03:04:05.000Z' }],
        schemaVersion: '1.0.0',
      },
      updatedAt: '2026-01-02T03:04:05.000Z',
    });

    const written = await storage.writeNote(ITEM, noteFixture({ oneLine: 'AI 生成版' }), ctx);
    assert.equal(written.value?.status, 'written');
    const payload = (await backend.getRecord('ai_note', key))?.payload as StoredNoteSet;
    const userVariant = payload.variants.find((entry) => 'variant' in entry && entry.variant === 'user_edited');
    assert.ok(userVariant && 'note' in userVariant);
    assert.equal(userVariant.note.oneLine, '用户改过的简记');
    assert.equal(payload.variants.length, 2);
  });

  it('简记载荷含 abstractNote 时直接报错', async () => {
    const { storage, ctx } = setup();
    const note = { ...noteFixture(), abstractNote: '偷偷覆盖摘要' } as unknown as ReturnType<typeof noteFixture>;
    await assert.rejects(() => storage.writeNote(ITEM, note, ctx), FieldOwnershipError);
  });
});

describe('字段归属白名单', () => {
  it('摘要字段被配置成其他字段时拒绝创建服务', () => {
    assert.throws(
      () => setup({ serviceOptions: { abstractField: 'libraryCatalog' } }),
      FieldOwnershipError,
    );
  });

  it('指标载荷出现 libraryCatalog 时直接报错', async () => {
    const { storage, ctx } = setup();
    const illegal = {
      ...metricSet('issn:0378-5955'),
      itemFields: { libraryCatalog: 'K1' },
    } as unknown as StoredMetricSet;
    await assert.rejects(() => storage.writeMetrics(illegal, ctx), FieldOwnershipError);
  });

  it('引文图载荷出现 callNumber 时直接报错', async () => {
    const { storage, ctx } = setup();
    const graph = {
      identity: {
        item: ITEM,
        doi: '10.1000/abc',
        pmid: null,
        arxivId: null,
        openAlexId: null,
        semanticScholarId: null,
        journal: { issn: null, issnL: null, title: null, aliases: [] },
        title: '示例论文题名',
        authors: [],
        year: 2024,
        matchedBy: ['doi'],
        matchConfidence: 1,
      },
      direction: 'references',
      edges: [],
      counts: [],
      coverage: [],
      schemaVersion: '1.0.0',
      callNumber: 'QA 1',
    } as unknown as StoredCitationGraph;
    await assert.rejects(() => storage.writeCitationGraph(graph, ctx), FieldOwnershipError);
  });
});

describe('缺失与零值', () => {
  it('指标 value 的 null 与 0 分别保存', async () => {
    const { storage, backend, ctx } = setup();
    const unknown = metricFixture({ metricName: 'JIF', system: 'jif', value: null, quartile: null });
    const zero = metricFixture({ metricName: '被引', system: 'other', value: 0, quartile: null });
    const result = await storage.writeMetrics(metricSet('issn:0378-5955', [unknown, zero]), ctx);
    assert.equal(result.value?.status, 'written');

    const stored = await backend.getRecord('metrics', 'issn:0378-5955');
    const payload = stored?.payload as StoredMetricSet;
    assert.equal(payload.metrics[0]?.value, null);
    assert.equal(payload.metrics[1]?.value, 0);
  });

  it('引文计数按来源分别保存，0 与 null 不混用', async () => {
    const { storage, backend, ctx } = setup();
    const graph: StoredCitationGraph = {
      identity: {
        item: ITEM,
        doi: '10.1000/abc',
        pmid: null,
        arxivId: null,
        openAlexId: null,
        semanticScholarId: null,
        journal: { issn: null, issnL: null, title: null, aliases: [] },
        title: '示例论文题名',
        authors: [],
        year: 2024,
        matchedBy: ['doi'],
        matchConfidence: 1,
      },
      direction: 'citations',
      edges: [],
      counts: [
        { provider: 'openalex', count: 0, fetchedAt: '2026-01-02T03:04:05.000Z' },
        { provider: 'semantic_scholar', count: null, fetchedAt: '2026-01-02T03:04:05.000Z' },
      ],
      coverage: [],
      schemaVersion: '1.0.0',
    };
    const written = await storage.writeCitationGraph(graph, ctx);
    assert.equal(written.value?.status, 'written');

    const stored = await backend.getRecord('citations', 'doi:10.1000/abc|citations');
    const payload = stored?.payload as StoredCitationGraph;
    assert.equal(payload.counts.length, 2);
    assert.equal(payload.counts[0]?.count, 0);
    assert.equal(payload.counts[1]?.count, null);

    const readBack = await storage.readCitationGraph(graph.identity, 'citations', ctx);
    assert.equal(readBack.status, 'success');
    assert.deepEqual(readBack.value?.counts, graph.counts);
  });

  it('外部数据缺少有效抓取时间时拒绝保存', async () => {
    const { storage, ctx } = setup();
    const badProvenance = {
      provider: 'jcr',
      sourceUrl: null,
      fetchedAt: '2023',
      schemaVersion: '1.1.0',
      method: null,
      note: null,
    } as Provenance;
    const bad = metricSet('issn:1', [metricFixture({ provenance: badProvenance })]);
    const result = await storage.writeMetrics(bad, ctx);
    assert.equal(result.status, 'failed');
  });
});

describe('摘要记录版本', () => {
  it('写入后插件存储保留来源与版本，读取时以 Zotero 当前值为准', async () => {
    const { storage, backend, zotero, ctx } = setup();
    const source = provenance({ provider: 'crossref', method: 'api' });
    await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: source, userConfirmed: false },
      ctx,
    );
    const stored = (await backend.getRecord('abstract', `${LIBRARY}/${ITEM_KEY}`))?.payload as StoredAbstract;
    assert.equal(stored.text, ABSTRACT_TEXT);
    assert.equal(stored.provenance?.provider, 'crossref');
    assert.equal(stored.schemaVersion, '1.0.0');

    zotero.setFieldValue(ITEM, 'abstractNote', '');
    const read = await storage.readAbstract(ITEM, ctx);
    assert.equal(read.value?.text, null);
    assert.equal(read.value?.provenance?.provider, 'crossref');
  });
});

describe('ProviderResult 不变量', () => {
  it('成功与失败结果都满足契约不变量', async () => {
    const { storage, identity, ctx } = setup({ items: [seedItem({ tags: ['pe/keep'] })] });
    const results: ProviderResult<unknown>[] = [
      await identity.resolve(ITEM, ctx),
      await identity.resolveJournal(ITEM, ctx),
      await storage.resolveIdentity(ITEM, ctx),
      await storage.readAbstract(ITEM, ctx),
      await storage.readNotes(ITEM, ctx),
      await storage.history(ITEM, ctx),
      await storage.undo('missing-token', ctx),
      await storage.exportJson(ctx),
      await storage.migrate(ctx),
      await storage.writeAbstract(
        { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
        ctx,
      ),
      await storage.writeTags(ITEM, ['pe/toread'], ctx),
      await storage.writeMetrics(metricSet('issn:0378-5955'), ctx),
      await storage.planTagRemoval('pe/toread', ctx),
      await storage.removeTag(
        {
          tag: 'pe/toread',
          scope: 'library',
          itemCount: 1,
          collectionCount: 0,
          sample: [ITEM],
          includesUserTags: false,
          requiresTypedConfirmation: true,
          undoToken: 'unknown',
        },
        'pe/toread',
        ctx,
      ),
      await storage.addExistingItemToCollection(ITEM, { libraryId: LIBRARY, collectionKey: 'C9' }, ctx),
      await storage.importJson(
        { schemaVersion: '1.0.0', exportedAt: '2026-01-02T03:04:05.000Z', records: [] },
        ctx,
      ),
    ];
    if (storage.extra) {
      results.push(
        await storage.extra.readExtra(ITEM, ctx),
        await storage.extra.writeExtraLine(ITEM, 'remark', '不变量检查', 'fill', ctx),
      );
    }
    if (storage.keywords) {
      results.push(
        await storage.keywords.readVocabulary(ctx),
        await storage.keywords.readItemIndex(ITEM, ctx),
      );
    }
    for (const result of results) {
      assert.equal(isValidProviderResult(result), true, `不满足不变量: ${result.status}`);
    }
  });
});

it('同篇DeGruyter HTML页面和DOI不冲突，用户手动None可实际写回',async()=>{
 const {storage,zotero,ctx}=setup({items:[seedItem({fields:{DOI:'10.1515/zna-1968-1247',url:'https://www.degruyterbrill.com/document/doi/10.1515/zna-1968-1247/html'}})]});
 const result=await storage.writeAbstract({item:ITEM,expectedCurrentValue:null,text:'None',provenance:{...provenance(),method:'manual-paste',sourceUrl:'https://doi.org/10.1515/zna-1968-1247'},userConfirmed:true},ctx);
 assert.equal(result.value?.status,'written');assert.equal(zotero.readRecord(ITEM)?.fields.abstractNote,'None');
});
