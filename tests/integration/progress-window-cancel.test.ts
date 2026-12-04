import assert from 'node:assert/strict';
import test from 'node:test';
import { openProgressWindow } from '../../src/app/adapters/progress-dialog.js';
import type { RuntimeZotero } from '../../src/app/runtime.js';
import type { ProgressArgs } from '../../src/app/windows/progress.js';

function fakeZotero(capture: { args: ProgressArgs | null; closed: boolean }): RuntimeZotero {
  return {
    getMainWindow: () => ({
      openDialog: (_url: string, _name: string, _features: string, args: ProgressArgs) => {
        capture.args = args;
        return { close: () => { capture.closed = true; } };
      },
    }),
  } as unknown as RuntimeZotero;
}

test('进度窗口参数：初始「跳过失败项目」、行状态与即时取消回调', () => {
  const capture: { args: ProgressArgs | null; closed: boolean } = { args: null, closed: false };
  const calls: number[] = [];
  let cancelAllCalls = 0;
  let skipChanges: boolean[] = [];
  const openedUrls: string[] = [];
  const handle = openProgressWindow(fakeZotero(capture), '查找全文', {
    skipFailed: true,
    onCancelRow: (id) => calls.push(id),
    onCancelAll: () => { cancelAllCalls += 1; },
    onSkipFailedChange: (value) => skipChanges.push(value),
    openUrl: (url) => openedUrls.push(url),
  });

  assert.ok(capture.args);
  assert.equal(capture.args?.title, '查找全文');
  assert.equal(capture.args?.state.skipFailed, true);
  assert.equal(handle.skipFailed(), true);

  handle.addRow({ id: 7, label: '一篇文献', url: 'https://doi.org/10.1000/x' });
  assert.equal(capture.args?.state.rows[0]?.url, 'https://doi.org/10.1000/x', '行标题带 DOI 链接');
  capture.args!.openUrl?.('https://doi.org/10.1000/x');
  assert.deepEqual(openedUrls, ['https://doi.org/10.1000/x'], '点击标题打开外部浏览器');
  handle.updateRow(7, 'skipped', '已跳过（此前手动取消过）');
  assert.equal(capture.args?.state.rows[0]?.status, 'skipped');
  assert.equal(capture.args?.state.rows[0]?.text, '已跳过（此前手动取消过）');

  // 补充说明：下载了但归不了位、忽略重复下载等提示。
  assert.equal(capture.args?.state.note, '');
  handle.note('「x.pdf」文库里已有同篇 PDF，已忽略重复下载');
  assert.equal(capture.args?.state.note, '「x.pdf」文库里已有同篇 PDF，已忽略重复下载');
  handle.note('');
  assert.equal(capture.args?.state.note, '');

  // 窗口脚本切换「跳过失败项目」→ 立即写回状态并回调持久化。
  capture.args!.state.skipFailed = false;
  capture.args!.onSkipFailedChange?.(false);
  assert.equal(handle.skipFailed(), false);
  assert.deepEqual(skipChanges, [false]);

  // 行内取消：立即回调（不再只等轮询），同时保留轮询兜底队列。
  capture.args!.cancelRow?.(7);
  assert.deepEqual(calls, [7]);
  assert.equal(handle.takeCancelled(), 7);
  assert.equal(handle.takeCancelled(), null);

  // 整体取消：立即通知打开方。
  capture.args!.cancelAll?.();
  assert.equal(handle.isCancelled(), true);
  assert.equal(cancelAllCalls, 1);

  handle.finish();
  assert.equal(capture.args?.state.done, true);
  handle.close();
  assert.equal(capture.closed, true);
});
