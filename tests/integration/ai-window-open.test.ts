import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { MENU_CONTRIBUTIONS } from '../../src/ui/contributions.js';
import type { AiWindowItemInput } from '../../src/ui/dom/ai-window.js';
import { FakeDocument } from '../ui/helpers/fake-dom.js';
import { addMainWindow, createFakeZotero } from './helpers/fake-runtime.js';

/**
 * 文库范围打开 AI 总结时，窗口必须先出现，列表材料后补；
 * 不能在 openDialog 之前把整库材料扫完，导致用户长时间看不到窗口。
 */
test('AI总结先开窗显示加载，列表载入完成前不能开始总结', async (t) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const zotero = createFakeZotero({
    items: [
      {
        key: 'ITEM1',
        fields: { title: '示例论文一', DOI: '10.1234/abc', date: '2020-01-01' },
        creators: [{ firstName: 'San', lastName: 'Zhang', creatorType: 'author' }],
      },
    ],
  });
  const main = addMainWindow(zotero);
  const app = createPaperEnricherApp({ zotero, inMemory: true, disabledModules: ['agent'] });
  await app.start();
  t.after(async () => {
    await app.stop();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const item = zotero.findItem('ITEM1');
  assert.ok(item);
  main.setSelection([item]);
  const aiMenu = MENU_CONTRIBUTIONS.find(contribution => contribution.window === 'ai');
  assert.ok(aiMenu);
  const focusBefore = main.focusCalls;
  await app.ui.openWindow(aiMenu, main, 'item', true);
  assert.equal(main.focusCalls, focusBefore + 1, '窗口打开后应取得焦点');
  const args = main.openDialogs.at(-1)?.args as {
    loadAiItems?: () => Promise<{ items: AiWindowItemInput[]; titles: Record<string, string> }>;
  } | undefined;
  assert.ok(args?.loadAiItems, '窗口参数应带后取列表的方法');
  const realLoad = args.loadAiItems;

  let release!: (value: { items: AiWindowItemInput[]; titles: Record<string, string> }) => void;
  let requested = 0;
  args.loadAiItems = () => {
    requested += 1;
    return new Promise(resolve => { release = resolve; });
  };

  const doc = new FakeDocument();
  for (const id of [
    'config-status', 'items', 'progress', 'progress-meter', 'progress-log',
    'btn-run', 'btn-cancel', 'use-fulltext', 'use-abstract', 'output-note',
  ]) doc.addElement(id);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { document: doc.asDomDocument(), arguments: [args], addEventListener() {}, close() {} },
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc.asDomDocument() });
  await import('../../src/app/windows/ai.js');
  await new Promise(resolve => setTimeout(resolve, 5));

  assert.equal(requested, 1, '窗口脚本应在挂载后异步请求列表');
  const status = doc.getElementById('config-status')!;
  assert.match(status.textContent, /正在读取/);
  assert.equal(status.hidden, false);
  assert.equal(doc.getElementById('btn-run')!.disabled, true, '列表还没到时不能开始总结');

  release(await realLoad());
  for (let index = 0; index < 200 && doc.getElementById('items')!.children.length === 0; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.ok(
    doc.getElementById('items')!.children.length > 0,
    `列表载入后应出现条目行（状态：${status.textContent}）`,
  );
  assert.match(doc.getElementById('items')!.children[0]!.textContent, /示例论文一/);
  assert.equal(status.hidden, true);
  assert.equal(doc.getElementById('btn-run')!.disabled, false, '列表载入后可以开始总结');
});
