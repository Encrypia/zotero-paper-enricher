import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { FakeDocument } from '../ui/helpers/fake-dom.js';
import { addMainWindow, createFakeZotero } from './helpers/fake-runtime.js';

/**
 * 「保存名单」必须把名单里的期刊写进「期刊信息」目录。
 *
 * 这里跑真实的窗口脚本（`app/windows/top-journals.ts`）：通过 `ui.openWindow` 拿到
 * 真正会传给窗口的参数，再用 fake 文档挂上脚本，模拟用户编辑名单后点「保存名单」。
 */
const ELEMENT_IDS = [
  'config-status', 'list', 'count', 'btn-save', 'btn-reload',
  'builtin-toggle', 'builtin-menu', 'btn-add-builtin', 'builtin-hint',
  'rows', 'search', 'btn-clear',
];

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let index = 0; index < 200; index += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`等待超时：${label}`);
}

test('点「保存名单」把名单写进期刊信息：新期刊补记录、重复保存不重复、取消 Top 只清标识', async (t) => {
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

  await app.ui.openWindow(
    { id: 'top-save', label: 'Top', window: 'topJournals', contexts: ['item'], order: 0, scopeFrom: 'context', description: 'Top' },
    main,
    'item',
    false,
  );
  const args = main.openDialogs.at(-1)?.args as Record<string, unknown> | undefined;
  assert.ok(args, '窗口参数应当已生成');

  const doc = new FakeDocument();
  for (const id of ELEMENT_IDS) doc.addElement(id, id === 'list' ? 'textarea' : 'div');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      document: doc.asDomDocument(),
      arguments: [args],
      addEventListener() {},
      confirm: () => true,
    },
  });
  await import('../../src/app/windows/top-journals.js');
  // 名单不再自动导入：打开时是空的，状态行提示用户手动加入。
  await waitFor(() => doc.getElementById('config-status')!.textContent.includes('名单为空'), '窗口载入完成');
  assert.equal(doc.getElementById('list')!.value, '', '打开窗口不自动导入内置名单');

  // 用户编辑名单后点保存
  doc.getElementById('list')!.value = ['Saved Journal A', 'saved journal a', 'Saved Journal B'].join('\n');
  doc.getElementById('btn-save')!.fire('click');
  await waitFor(() => (doc.getElementById('config-status')!.textContent.includes('新加入期刊信息 2 个')), '保存完成');

  const rows = await app.journalCatalog.list();
  assert.deepEqual(rows.map((row) => row.title).sort(), ['Saved Journal A', 'Saved Journal B'], '名单里的期刊进入期刊信息目录');
  assert.ok(rows.every((row) => row.top === true), '新加入的期刊带 TOP 标识');
  assert.ok(rows.every((row) => row.impactFactor === null && row.quartile === null), '没有伪造 IF 或分区');

  // 重复保存：不再新增，也不重复写
  doc.getElementById('btn-save')!.fire('click');
  await waitFor(() => doc.getElementById('config-status')!.textContent.includes('期刊信息无变化'), '第二次保存完成');
  assert.equal((await app.journalCatalog.list()).length, 2, '重复保存不会重复添加');

  // 取消 Top：期刊记录保留，TOP 标识清掉
  doc.getElementById('list')!.value = 'Saved Journal B';
  doc.getElementById('btn-save')!.fire('click');
  await waitFor(() => (doc.getElementById('config-status')!.textContent.includes('共 1 条')), '第三次保存完成');
  const after = await app.journalCatalog.list();
  assert.deepEqual(after.map((row) => row.title).sort(), ['Saved Journal A', 'Saved Journal B'], '取消 Top 不删除期刊记录');
  assert.equal(after.find((row) => row.title === 'Saved Journal B')?.top, true);
  assert.equal(after.find((row) => row.title === 'Saved Journal A')?.top, false, '从名单移除后不再标 Top');
  assert.equal(zotero.httpCalls.length, 0, '整个过程不联网');
});
