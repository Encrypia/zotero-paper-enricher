import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import type { UiPreferenceStore } from '../../src/ui/settings-state.js';
import { metric } from '../ui/helpers.js';
import { FakeDocument } from '../ui/helpers/fake-dom.js';
import { addMainWindow, createFakeZotero } from './helpers/fake-runtime.js';

/**
 * 「期刊信息」窗口的「加入 Top / 移出 Top」必须真的改名单，并同步期刊信息的 Top 标识。
 *
 * 跑真实窗口脚本 `app/windows/journals.ts`：从 `ui.openWindow` 取窗口参数，用 fake 文档挂脚本，
 * 点行内的「加入 Top」按钮，再检查偏好与期刊目录。
 */
const ELEMENT_IDS = [
  'config-status', 'progress', 'progress-meter', 'rows', 'scroller',
  'btn-fill-missing', 'btn-update-all', 'btn-clear-all', 'btn-cancel',
];

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let index = 0; index < 300; index += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`等待超时：${label}`);
}

function actionButtons(doc: FakeDocument, title: string) {
  const row = doc.getElementById('rows')!.children.find((child) => child.children[0]?.textContent === title);
  assert.ok(row, `没有 ${title} 这一行`);
  return row!.children[7]!.findAll((node) => node.tag === 'button');
}

test('期刊信息窗口里能给期刊加入 / 移出 Top 名单', async (t) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const zotero = createFakeZotero();
  const main = addMainWindow(zotero);
  const app = createPaperEnricherApp({ zotero, inMemory: true, disabledModules: ['agent'] });
  await app.start();
  t.after(async () => {
    await app.stop();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  // 先有一本不带 Top 的期刊
  const journal = { title: 'Catalog Journal', issn: '1234-5678', issnL: null, aliases: [] };
  const ctx = app.createJobContext('top-toggle', new AbortController().signal);
  await app.services.storage.writeMetrics(
    { journalKey: journal.issn, journal, metrics: [metric('jif', null, { journal, value: 6.5, topJournal: false })], schemaVersion: '1.3.3' },
    ctx,
  );

  await app.ui.openWindow(
    { id: 'journals-top', label: '期刊信息', window: 'journals', contexts: ['item'], order: 0, scopeFrom: 'context', description: '期刊信息' },
    main,
    'item',
    false,
  );
  const args = main.openDialogs.at(-1)?.args as Record<string, unknown> | undefined;
  assert.ok(args, '窗口参数应当已生成');

  const doc = new FakeDocument();
  for (const id of ELEMENT_IDS) doc.addElement(id, id === 'rows' ? 'tbody' : 'div');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { document: doc.asDomDocument(), arguments: [args], addEventListener() {}, confirm: () => true },
  });
  await import('../../src/app/windows/journals.js');
  await waitFor(() => doc.getElementById('rows')!.children.length >= 1, '期刊列表载入');

  assert.equal((await app.journalCatalog.list())[0]?.top, false, '初始不在 Top 名单');
  const store = args.preferenceStore as UiPreferenceStore;
  const [topButton] = actionButtons(doc, 'Catalog Journal');
  assert.equal(topButton?.textContent, '加入 Top');

  topButton!.fire('click');
  await waitFor(() => doc.getElementById('config-status')!.textContent.includes('加入 Top 名单'), '加入完成');
  assert.deepEqual((await store.read()).topJournalList, ['Catalog Journal'], '名单里加入该期刊');
  assert.equal((await app.journalCatalog.list())[0]?.top, true, '期刊信息里的 Top 标识同步');

  // 再点变成「移出 Top」：记录保留、标识清掉
  await waitFor(() => actionButtons(doc, 'Catalog Journal')[0]?.textContent === '移出 Top', '按钮变为移出');
  actionButtons(doc, 'Catalog Journal')[0]!.fire('click');
  await waitFor(() => doc.getElementById('config-status')!.textContent.includes('移出 Top 名单'), '移出完成');
  const after = await app.journalCatalog.list();
  assert.equal(after.length, 1, '移出 Top 不删除期刊记录');
  assert.equal(after[0]?.top, false);
  assert.equal(after[0]?.impactFactor, 6.5, 'IF 不受影响');
  assert.equal(zotero.httpCalls.length, 0, '整个过程不联网');
});
