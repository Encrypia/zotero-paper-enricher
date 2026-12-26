import assert from 'node:assert/strict';
import test from 'node:test';
import { TaskCancelledError } from '../../src/core/index.js';
import { SERVICE_NAMES } from '../../src/contracts/index.js';
import { app, onMainWindowLoad, onMainWindowUnload, shutdown, startup } from '../../src/app/entry.js';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { MENU_CONTRIBUTIONS } from '../../src/ui/contributions.js';
import { addMainWindow, createFakeZotero, type FakeElement, type FakeWindow } from './helpers/fake-runtime.js';

const ADDON = { id: 'paper-enricher@local.research', version: '0.2.0', rootURI: 'file:///fake/addon/' };

async function boot() {
  const zotero = createFakeZotero({
    items: [
      {
        key: 'ITEM1',
        fields: { title: '示例论文一', DOI: '10.1234/abc', date: '2020-01-01', abstractNote: '' },
        creators: [{ firstName: 'San', lastName: 'Zhang', creatorType: 'author' }],
      },
      {
        key: 'ITEM2',
        fields: { title: '示例论文二', DOI: '10.1234/def', date: '2021-01-01' },
        creators: [{ firstName: 'Si', lastName: 'Li', creatorType: 'author' }],
      },
    ],
    collections: [{ key: 'COL1', name: '我的收藏夹', itemKeys: ['ITEM1', 'ITEM2'] }],
  });
  const first = addMainWindow(zotero);
  const second = addMainWindow(zotero);
  const report = await startup(ADDON, zotero, undefined);
  return { zotero, first, second, report };
}

function menuItem(popup: FakeElement[], id: string): FakeElement {
  const found = popup.find((element) => element.id === id);
  assert.ok(found, `菜单项 ${id} 未注册；实际：${popup.map((element) => element.id).join(', ')}`);
  return found;
}

async function flush(rounds = 5): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

test('bootstrap：startup 启动全部模块并注册三处菜单', async (t) => {
  const { first, second, report } = await boot();
  t.after(async () => {
    await shutdown();
  });

  assert.equal(report.addonId, ADDON.id);
  assert.equal(report.addonVersion, '0.2.0');
  assert.equal(report.services, SERVICE_NAMES.length);
  assert.equal(report.modules.length, 11);
  assert.equal(report.zoteroVersionSupported, true);

  for (const window of [first, second]) {
    const itemPopup = window.popupChildren('zotero-itemmenu');
    const collectionPopup = window.popupChildren('zotero-collectionmenu');
    const toolsPopup = window.popupChildren('menu_ToolsPopup');
    for (const contribution of MENU_CONTRIBUTIONS) {
      menuItem(itemPopup, `${contribution.id}-item`);
      menuItem(collectionPopup, `${contribution.id}-collection`);
    }
    // 设置入口已迁到 Zotero 首选项，工具菜单不再有本插件的设置项。
    assert.deepEqual(
      toolsPopup.filter((element) => element.id === 'pe-settings-menu-tools'),
      [],
      '工具菜单不应再出现设置入口',
    );
    // 每处菜单前面有分组分隔符。
    assert.ok(itemPopup.some((element) => element.id === 'pe-menu-sep-item'));
    assert.ok(collectionPopup.some((element) => element.id === 'pe-menu-sep-collection'));
  }
  assert.equal(app()?.state().started.length, 11);
});

test('bootstrap：窗口加载注册菜单，卸载注销菜单', async (t) => {
  const { zotero } = await boot();
  t.after(async () => {
    await shutdown();
  });

  const late = addMainWindow(zotero);
  assert.equal(late.popupChildren('zotero-itemmenu').length, 0);
  onMainWindowLoad(late);
  assert.ok(late.popupChildren('zotero-itemmenu').some((element) => element.id === 'pe-scan-menu-item'));
  onMainWindowUnload(late);
  assert.deepEqual(late.popupChildren('zotero-itemmenu'), []);
  assert.deepEqual(late.popupChildren('menu_ToolsPopup'), []);
});

test('bootstrap：shutdown 注销菜单、停止模块并可再次启动（不重复菜单）', async (t) => {
  const { zotero, first } = await boot();
  await shutdown();
  assert.equal(app(), null);
  assert.deepEqual(first.popupChildren('zotero-itemmenu'), []);
  assert.deepEqual(first.popupChildren('zotero-collectionmenu'), []);
  assert.deepEqual(first.popupChildren('menu_ToolsPopup'), []);

  await startup(ADDON, zotero, undefined);
  t.after(async () => {
    await shutdown();
  });
  const ids = first.popupChildren('zotero-itemmenu').map((element) => element.id);
  assert.equal(ids.filter((id) => id === 'pe-scan-menu-item').length, 1, '重复启动不得重复注册菜单');
});

test('bootstrap：重复调用 startup 会先干净停掉旧实例', async (t) => {
  const { zotero, first } = await boot();
  await startup(ADDON, zotero, undefined);
  t.after(async () => {
    await shutdown();
  });
  const ids = first.popupChildren('zotero-itemmenu').map((element) => element.id);
  assert.equal(ids.filter((id) => id === 'pe-scan-menu-item').length, 1);
});

test('bootstrap：缺少必需 API 时启动失败（不会半初始化）', async () => {
  const broken = createFakeZotero();
  const backup = broken.Items;
  broken.Items = undefined;
  try {
    await assert.rejects(() => startup(ADDON, broken, undefined), /缺少必需 API/);
    assert.equal(app(), null);
  } finally {
    broken.Items = backup;
  }
});

test('bootstrap：shutdown 取消在跑的任务', async (t) => {
  await boot();
  const current = app();
  assert.ok(current);
  t.after(async () => {
    await shutdown();
  });

  let settled = '';
  const pending = current.queue.submit({
    idempotencyKey: 'long-task',
    label: '长任务',
    provider: null,
    run: async (ctx) => {
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 30_000);
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new TaskCancelledError());
          });
        });
        settled = 'resolved';
      } catch (error) {
        settled = error instanceof TaskCancelledError ? 'cancelled' : 'error';
        throw error;
      }
    },
  });

  await flush();
  await shutdown();
  await assert.rejects(() => pending, TaskCancelledError);
  assert.equal(settled, 'cancelled');
  assert.equal(app(), null);
});

test('菜单命令：文献右键打开补全窗口并带上范围与标题', async (t) => {
  const { zotero, first } = await boot();
  t.after(async () => {
    await shutdown();
  });
  const item = zotero.findItem('ITEM1');
  assert.ok(item);
  first.setSelection([item]);

  const menuElement = menuItem(first.popupChildren('zotero-itemmenu'), 'pe-scan-menu-item');
  menuElement.dispatch('command');
  await flush(10);

  assert.equal(first.openDialogs.length, 1);
  assert.equal(first.focusCalls, 1, '窗口打开后应取得焦点');
  const dialog = first.openDialogs[0]!;
  assert.equal(dialog.url, 'chrome://paper-enricher/content/scan.xhtml');
  assert.equal(dialog.name, 'pe-scan-window');
  const args = dialog.args as {
    kind: string;
    items: Array<{ libraryId: number; itemKey: string }>;
    mode: string;
    titles: Record<string, string>;
  };
  assert.equal(args.kind, 'scan');
  assert.equal(args.mode, 'selected_items');
  assert.deepEqual(args.items, [{ libraryId: 1, itemKey: 'ITEM1' }]);
  assert.equal(args.titles['1/ITEM1'], '示例论文一');
});

test('AI总结先打开窗口再异步读取列表；不先扫描大范围，且打开后取得焦点', async (t) => {
  const { zotero, first } = await boot();
  t.after(async () => {
    await shutdown();
  });
  const item = zotero.findItem('ITEM1');
  assert.ok(item);
  first.setSelection([item]);
  const focusBefore = first.focusCalls;

  menuItem(first.popupChildren('zotero-itemmenu'), 'pe-ai-menu-item').dispatch('command');
  await flush(10);

  assert.equal(first.openDialogs.length, 1);
  assert.equal(first.focusCalls, focusBefore + 1);
  const dialog = first.openDialogs[0]!;
  assert.equal(dialog.url, 'chrome://paper-enricher/content/ai.xhtml');
  const args = dialog.args as {
    aiItems?: unknown[];
    items?: Array<{ libraryId: number; itemKey: string }>;
    loadAiItems?: () => Promise<{ items: Array<{ label?: string }>; titles: Record<string, string> }>;
  };
  assert.deepEqual(args.aiItems, [], '开窗时还不读取本地材料');
  assert.equal(typeof args.loadAiItems, 'function');
  assert.deepEqual(args.items, [{ libraryId: 1, itemKey: 'ITEM1' }]);

  const loaded = await args.loadAiItems!();
  assert.equal(loaded.items.length, 1);
  assert.equal(loaded.items[0]?.label, '示例论文一');
  assert.equal(loaded.titles['1/ITEM1'], '示例论文一');
});

test('收藏夹右键但选的是「我的文库」：按整个文库处理，不报未选择收藏夹', async (t) => {
  const { first } = await boot();
  t.after(async () => {
    await shutdown();
  });
  // 右键文库根节点：getSelectedCollection() 返回 false，只有文库 ID。
  first.setSelection([], null);

  const menuElement = menuItem(first.popupChildren('zotero-collectionmenu'), 'pe-scan-menu-collection');
  menuElement.dispatch('command');
  await flush(10);

  assert.deepEqual(first.alerts, [], '不应再弹「请先选择文献或收藏夹」');
  const dialog = first.openDialogs.at(-1);
  assert.ok(dialog);
  assert.equal(dialog.url, 'chrome://paper-enricher/content/scan.xhtml');
  const args = dialog.args as {
    mode: string;
    items: Array<{ itemKey: string }>;
    collection: unknown;
    collectionName: string | null;
    libraryId: number | null;
  };
  assert.equal(args.mode, 'library', '整个文库用单独的模式，不再当成收藏夹');
  assert.equal(args.collection, null);
  assert.equal(args.libraryId, 1);
  assert.deepEqual(args.items.map((entry) => entry.itemKey).sort(), ['ITEM1', 'ITEM2'], '枚举文库里的全部文献');
  assert.ok(args.collectionName, '带上文库名称用于文案');
});

test('菜单命令：收藏夹右键按收藏夹范围枚举条目', async (t) => {
  const { zotero, first } = await boot();
  t.after(async () => {
    await shutdown();
  });
  const collection = zotero.collections[0];
  assert.ok(collection);
  first.setSelection([], collection);

  const menuElement = menuItem(first.popupChildren('zotero-collectionmenu'), 'pe-recommend-menu-collection');
  menuElement.dispatch('command');
  await flush(10);

  const dialog = first.openDialogs.at(-1);
  assert.ok(dialog);
  assert.equal(dialog.url, 'chrome://paper-enricher/content/recommend.xhtml');
  const args = dialog.args as {
    mode: string;
    includeSubcollections: boolean;
    items: Array<{ itemKey: string }>;
    seeds: Array<{ item: { itemKey: string } }>;
    collection: { collectionKey: string } | null;
  };
  assert.equal(args.mode, 'collection');
  assert.equal(args.includeSubcollections, false, '列表没开「显示子收藏夹」时只看当前收藏夹');
  assert.deepEqual(args.items.map((entry) => entry.itemKey).sort(), ['ITEM1', 'ITEM2']);
  assert.equal(args.seeds.length, 2);
  assert.equal(args.collection?.collectionKey, 'COL1');
});

test('列表开着「显示子收藏夹中的条目」时，收藏夹范围包含子收藏夹', async (t) => {
  const zotero = createFakeZotero({
    items: [
      { key: 'PARENT1', fields: { title: '父收藏夹论文', DOI: '10.1234/p1' } },
      { key: 'CHILD1', fields: { title: '子收藏夹论文', DOI: '10.1234/c1' } },
      { key: 'OTHER1', fields: { title: '子收藏夹论文二', DOI: '10.1234/c2' } },
      { key: 'SHARED1', fields: { title: '父子都收的论文', DOI: '10.1234/s1' } },
    ],
    collections: [
      // SHARED1 同时在父收藏夹和子收藏夹里：Zotero 列表只显示一次，插件也不能算两次。
      { key: 'PARENT', name: '父收藏夹', itemKeys: ['PARENT1', 'SHARED1'] },
      { key: 'CHILD', name: '子收藏夹', parentKey: 'PARENT', itemKeys: ['CHILD1', 'OTHER1', 'SHARED1'] },
    ],
  });
  const first = addMainWindow(zotero);
  await startup(ADDON, zotero, undefined);
  t.after(async () => {
    await shutdown();
  });
  // Zotero 的「显示子收藏夹中的条目」开关（Zotero.Prefs 的短名）。
  zotero.savedPrefs.set('recursiveCollections', true);

  const parent = zotero.collections.find((collection) => collection.key === 'PARENT');
  assert.ok(parent);
  first.setSelection([], parent);
  const menuElement = menuItem(first.popupChildren('zotero-collectionmenu'), 'pe-scan-menu-collection');
  menuElement.dispatch('command');
  await flush(10);

  const args = first.openDialogs.at(-1)?.args as {
    mode: string;
    includeSubcollections: boolean;
    items: Array<{ itemKey: string }>;
  };
  assert.equal(args.mode, 'collection_recursive');
  assert.equal(args.includeSubcollections, true);
  assert.deepEqual(
    args.items.map((entry) => entry.itemKey).sort(),
    ['CHILD1', 'OTHER1', 'PARENT1', 'SHARED1'],
    '父收藏夹 + 子收藏夹全部条目，重复成员只算一次，和右侧列表数量一致',
  );
});

test('菜单命令：设置不再走工具菜单，改由首选项面板提供', async (t) => {
  const { zotero, first } = await boot();
  t.after(async () => {
    await shutdown();
  });

  // 工具菜单里不应再有设置入口。
  const toolsPopup = first.popupChildren('menu_ToolsPopup');
  assert.deepEqual(
    toolsPopup.filter((element) => element.id === 'pe-settings-menu-tools'),
    [],
    '设置入口已迁移到 Zotero 首选项',
  );

  // 首选项面板通过 PreferencePanes.register 注册，指向 settings-pane 片段。
  const panes = zotero.registeredPanes;
  assert.equal(panes.length, 1, '应注册一个首选项面板');
  const pane = panes[0];
  assert.equal(pane?.label, '论文补全');
  assert.match(String(pane?.src ?? ''), /content\/settings-pane\.xhtml$/);
  assert.deepEqual(pane?.scripts, ['file:///fake/addon/content/settings-pane.js']);
});

test('菜单命令：没有选中文献时给出提示而不打开窗口', async (t) => {
  const { first } = await boot();
  t.after(async () => {
    await shutdown();
  });
  first.setSelection([]);
  menuItem(first.popupChildren('zotero-itemmenu'), 'pe-ai-menu-item').dispatch('command');
  await flush(10);
  assert.equal(first.openDialogs.length, 0);
  assert.equal(first.alerts.length, 1);
});

test('check：createPaperEnricherApp 在内存模式下也可装配（不依赖 prefs 默认值）', async () => {
  const zotero = createFakeZotero();
  const memoryApp = createPaperEnricherApp({ zotero, inMemory: true, logLevel: 'error' });
  await memoryApp.start();
  assert.equal(memoryApp.state().started.length, 11);
  await memoryApp.stop();
});

test('首选项面板：services 句柄挂在共享 Zotero 单例与主窗口上，停用后清除', async () => {
  const zotero = createFakeZotero();
  const window = addMainWindow(zotero);
  const memoryApp = createPaperEnricherApp({ zotero, inMemory: true, logLevel: 'error' });

  const shared = (zotero as unknown as Record<string, unknown>).paperEnricherApp as
    | { services?: unknown }
    | undefined;
  assert.ok(shared, '共享 Zotero 单例上应暴露 paperEnricherApp');
  assert.equal(typeof shared.services, 'object');

  memoryApp.onMainWindowLoad(window as never);
  const onWindow = (window as unknown as Record<string, unknown>).PaperEnricherApp as
    | { services?: unknown }
    | undefined;
  assert.ok(onWindow, '主窗口上应暴露 PaperEnricherApp');
  assert.equal(onWindow.services, shared.services);

  await memoryApp.start();
  await memoryApp.stop();
  assert.equal((zotero as unknown as Record<string, unknown>).paperEnricherApp, undefined);
});

test('菜单项带图标（list-style-image，新版 XUL 不再读 image 属性）', async (t) => {
  const { first } = await boot();
  t.after(async () => {
    await shutdown();
  });
  const item = menuItem(first.popupChildren('zotero-itemmenu'), 'pe-scan-menu-item');
  assert.equal(item.getAttribute('class'), 'menuitem-iconic');
  const style = item.getAttribute('style') ?? '';
  assert.match(
    style,
    /list-style-image:url\("chrome:\/\/paper-enricher\/content\/icons\/pe-16\.png"\)/,
    `应通过 list-style-image 指定图标，实际：${style}`,
  );
});

test('启动时给已打开的主窗口补挂列选择器分组', async () => {
  const zotero = createFakeZotero({ dataDirectory: 'E:\\Zotero' });
  addMainWindow(zotero);
  const memoryApp = createPaperEnricherApp({ zotero, inMemory: true, logLevel: 'error' });

  await memoryApp.start();
  // 等日志写入落定。
  for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setTimeout(resolve, 5));

  const logPath = [...zotero.files.keys()].find((path) => path.endsWith('column-picker.log'));
  assert.ok(logPath, `应在数据目录写诊断日志，实际写入：${[...zotero.files.keys()].join(', ')}`);
  assert.match(String(zotero.files.get(logPath)), /开始挂载列选择器监听/);
  await memoryApp.stop();
});

test('check：菜单描述符与窗口描述符一一对应', async (t) => {  const { first } = await boot();
  t.after(async () => {
    await shutdown();
  });
  const expected = [
    ['pe-scan-menu-item', 'scan'],
    ['pe-ai-menu-item', 'ai'],
    ['pe-recommend-menu-item', 'recommend'],
  ] as const;
  for (const [id, kind] of expected) {
    assert.equal(app()?.ui.windowKindFor(id.replace(/-item$/, '')), kind);
    menuItem(first.popupChildren('zotero-itemmenu'), id);
  }
});

// 让 FakeWindow 类型在本文件可见（仅类型用途）。
export type { FakeWindow };

test('查找全文入口：条目菜单 + 收藏夹/文库菜单各一处，名称就是「查找全文」', async (t) => {
  const { zotero, first } = await boot();
  t.after(async () => {
    await shutdown();
  });
  const itemPopup = first.popupChildren('zotero-itemmenu');
  const collectionPopup = first.popupChildren('zotero-collectionmenu');
  const itemEntry = menuItem(itemPopup, 'pe-fulltext-menu-item');
  assert.equal(itemEntry.getAttribute('label'), '查找全文');
  const collectionEntry = menuItem(collectionPopup, 'pe-fulltext-menu-collection');
  assert.equal(collectionEntry.getAttribute('label'), '查找全文');
  assert.ok(itemEntry.getAttribute('image')?.includes('pe-16.png'), '带插件图标，和原生菜单区分');

  // 没选中期刊条目时，条目菜单入口隐藏。
  first.document.getElementById('zotero-itemmenu')?.dispatch?.('popupshowing');
  assert.equal(itemEntry.getAttribute('hidden'), 'true');
  // 选中期刊条目后显示。
  const itemsApi = zotero.Items as unknown as {
    getAll(libraryID: number, onlyTopLevel?: boolean, includeDeleted?: boolean, includeChildren?: boolean): Promise<number[]>;
    getAsync(id: number): Promise<unknown>;
  };
  const ids = await itemsApi.getAll(1, true, false, true);
  const all: Array<{ itemType?: string; isRegularItem?(): boolean }> = [];
  for (const id of ids) {
    const loaded = await itemsApi.getAsync(id);
    const item = Array.isArray(loaded) ? loaded[0] : loaded;
    if (item) all.push(item as { itemType?: string; isRegularItem?(): boolean });
  }
  const journal = all.find((item) => item.itemType === 'journalArticle');
  assert.ok(journal, 'fixture 里应有期刊条目');
  first.setSelection([journal] as never);
  first.document.getElementById('zotero-itemmenu')?.dispatch?.('popupshowing');
  assert.equal(itemEntry.getAttribute('hidden'), null);
});
