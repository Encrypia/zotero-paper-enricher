import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createItemTreeColumns } from '../../src/app/item-tree-columns.js';
import type { RuntimeItem, RuntimeZotero } from '../../src/app/runtime.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createNullLogger } from '../../src/contracts/logging.js';
import { succeeded } from '../../src/contracts/results.js';
import { fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/index.js';

interface RegisteredColumn {
  dataKey: string;
  label: string;
  dataProvider(item: unknown, dataKey: string): string;
}

function fakeZotero(withApi = true) {
  const columns = new Map<string, RegisteredColumn>();
  const counters = { refreshes: 0, rowCacheClears: 0, invalidates: 0 };
  const zotero = {
    ItemTreeManager: withApi
      ? {
          registerColumn(option: RegisteredColumn & { pluginID?: string }) {
            columns.set(option.dataKey, option);
            return option.dataKey;
          },
          unregisterColumn(dataKey: string) {
            return columns.delete(dataKey);
          },
          refreshColumns() {
            counters.refreshes += 1;
          },
        }
      : undefined,
    getMainWindows: () => [
      {
        ZoteroPane: {
          itemsView: {
            invalidateRowCache() {
              counters.rowCacheClears += 1;
            },
            tree: {
              invalidate() {
                counters.invalidates += 1;
              },
            },
          },
        },
      },
    ],
  } as unknown as RuntimeZotero;
  return { zotero, columns, counters };
}

function item(key: string, regular = true): RuntimeItem {
  return { key, libraryID: 1, isRegularItem: () => regular } as unknown as RuntimeItem;
}

function setup(withApi = true) {
  const { zotero, columns, counters } = fakeZotero(withApi);
  const mock = createMockServices();
  const handle = createItemTreeColumns({
    zotero,
    services: mock.services,
    logger: createNullLogger(),
    pluginID: 'paper-enricher@local.research',
    createContext: (jobId) => createMockJobContext({ jobId }),
    ttlMs: 60_000,
  });
  return { handle, columns, mock, counters };
}

describe('条目列表自定义列', () => {
  it('注册 9 个列，停用时按返回的前缀键注销', () => {
    const { handle, columns } = setup();
    assert.equal(handle.register(), true);
    assert.deepEqual(
      [...columns.keys()].sort(),
      [
        'peCiting',
        'peCountry',
        'peImpactFactor',
        'peInstitution',
        'peKeywords',
        'peNote',
        'peQuartile',
        'peReferenced',
        'peTop',
      ].sort(),
    );
    for (const column of columns.values()) {
      assert.equal(typeof (column as unknown as { width: unknown }).width, 'string', 'width 必须是字符串');
    }
    handle.unregister();
    assert.equal(columns.size, 0);
  });

  it('没有 ItemTreeManager 时安全跳过', () => {
    const { handle } = setup(false);
    assert.equal(handle.register(), false);
    handle.unregister();
  });

  it('dataProvider 先返回空串，读到数据后给出文本', async () => {
    const { handle, columns, mock } = setup();
    handle.register();
    const noteColumn = columns.get('peNote');
    assert.ok(noteColumn);
    assert.equal(typeof (noteColumn as unknown as { width: unknown }).width, 'string');

    mock.services.storage.readNotes = async () =>
      succeeded(
        {
          item: fixtureItemRef({ itemKey: 'AAAA1111' }),
          variants: [
            {
              variant: 'ai_generated',
              editedAt: null,
              note: { oneLine: '一句话结论' },
            },
          ],
          schemaVersion: '1.0.0',
        } as never,
        fixtureProvenance({ provider: 'storage' }),
      );

    const target = item('AAAA1111');
    assert.equal(noteColumn.dataProvider(target, 'peNote'), '', '首次取用先返回空，后台读取');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(noteColumn.dataProvider(target, 'peNote'), '一句话结论');
  });

  it('自己没有简记时继承 extra 的 remark 行', async () => {
    const { handle, columns, mock } = setup();
    handle.register();
    const noteColumn = columns.get('peNote');
    assert.ok(noteColumn);

    mock.services.storage.readNotes = async () =>
      succeeded(
        { item: fixtureItemRef({ itemKey: 'AAAA1111' }), variants: [], schemaVersion: '1.0.0' } as never,
        fixtureProvenance({ provider: 'storage' }),
      );
    mock.services.storage.extra = {
      readExtra: async () => succeeded('DOI: 10.1/x\nremark: 其他插件写的简记', fixtureProvenance({ provider: 'storage' })),
      writeExtraLine: async () => {
        throw new Error('测试不写入');
      },
    };

    const target = item('AAAA1111');
    assert.equal(noteColumn.dataProvider(target, 'peNote'), '', '首次取用先返回空，后台读取');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(noteColumn.dataProvider(target, 'peNote'), '其他插件写的简记');
  });

  it('期刊指标加载后保留已读出的简记和 AI 标签', async () => {
    const { handle, columns, mock } = setup();
    mock.services.storage.metrics = { readMetrics: async () => succeeded([], fixtureProvenance()) } as never;
    mock.services.storage.readNotes = async () => succeeded({
      item: fixtureItemRef(), variants: [{ variant: 'ai_generated', editedAt: null, note: { oneLine: '保留简记' } }], schemaVersion: '1.0.0',
    } as never, fixtureProvenance());
    mock.services.storage.keywords = { readItemIndex: async () => succeeded({
      topics: [{ term: 'SERS', source: 'model' }, { term: 'sers', source: 'model' }],
      methods: [], tasks: [], objects: [], datasets: [], metrics: [], conclusions: [],
    } as never, fixtureProvenance()) } as never;
    handle.register();
    const target = item('COMBINED');
    columns.get('peKeywords')!.dataProvider(target, 'peKeywords');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(columns.get('peNote')!.dataProvider(target, 'peNote'), '保留简记');
    assert.equal(columns.get('peKeywords')!.dataProvider(target, 'peKeywords'), 'SERS');
    handle.unregister();
  });

  it('数据到达后只重画列表，不调用会把滚动拉回选中项的 refreshColumns', async () => {
    const { handle, columns, counters } = setup();
    handle.register();
    const target = item('REPAINT');
    assert.equal(columns.get('peNote')!.dataProvider(target, 'peNote'), '');
    // 去抖 300ms
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(
      counters.refreshes,
      0,
      'refreshColumns 会走 refreshAndMaintainSelection，重新载入列表并把滚动位置拉回选中项',
    );
    assert.ok(counters.rowCacheClears >= 1, '要清行缓存，单元格才会重新取到新值');
    assert.ok(counters.invalidates >= 1, '要重画可见行');
    handle.unregister();
  });

  it('拿不到条目列表视图时不回退到 refreshColumns', async () => {
    const columns = new Map<string, RegisteredColumn>();
    let refreshes = 0;
    const zotero = {
      ItemTreeManager: {
        registerColumn(option: RegisteredColumn & { pluginID?: string }) {
          columns.set(option.dataKey, option);
          return option.dataKey;
        },
        unregisterColumn(dataKey: string) {
          return columns.delete(dataKey);
        },
        refreshColumns() {
          refreshes += 1;
        },
      },
      getMainWindows: () => [],
    } as unknown as RuntimeZotero;
    const handle = createItemTreeColumns({
      zotero,
      services: createMockServices().services,
      logger: createNullLogger(),
      pluginID: 'paper-enricher@local.research',
      createContext: (jobId) => createMockJobContext({ jobId }),
      ttlMs: 60_000,
    });
    handle.register();
    columns.get('peNote')!.dataProvider(item('NOVIEW'), 'peNote');
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(refreshes, 0, '宁可不刷新，也不要为了刷新而让列表跳动');
    handle.unregister();
  });

  it('非文献条目不查库，直接返回空', () => {
    const { handle, columns } = setup();
    handle.register();
    const topColumn = columns.get('peTop');
    assert.ok(topColumn);
    assert.equal(topColumn.dataProvider(item('ATT00001', false), 'peTop'), '');
  });

  it('计数列使用来源总数，空 DOI 列表不影响 800 与真实零值的显示', async () => {
    const { handle, columns, mock } = setup();
    mock.services.storage.readCitationGraph = async (identity, direction) => succeeded({
      identity, direction, edges: [], counts: [{ provider: 'mock', count: direction === 'citations' ? 800 : 0, fetchedAt: '2026-10-25T00:00:00Z' }], coverage: [], schemaVersion: '1.3.1',
    }, fixtureProvenance());
    handle.register();
    const target = item('COUNTS');
    columns.get('peCiting')!.dataProvider(target, 'peCiting');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(columns.get('peCiting')!.dataProvider(target, 'peCiting'), '800');
    assert.equal(columns.get('peReferenced')!.dataProvider(target, 'peReferenced'), '0');
  });
});
