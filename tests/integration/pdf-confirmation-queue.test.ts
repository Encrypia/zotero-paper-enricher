import assert from 'node:assert/strict';
import test from 'node:test';
import { createPdfConfirmationQueue, type PdfConfirmationTask } from '../../src/app/pdf-confirmation-queue.js';
import { createPdfIdentityWorkflow } from '../../src/app/adapters/pdf-identity.js';
import { createPdfIssueStore } from '../../src/app/adapters/pdf-issues.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { createMockServices, createMockJobContext, fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import type { RuntimeZotero } from '../../src/app/runtime.js';
import type { FulltextGateway } from '../../src/modules/fulltext/index.js';
import type { PdfIdentityAnswer } from '../../src/app/adapters/pdf-identity-dialog.js';
import type { PdfIdentityIssue } from '../../src/app/adapters/pdf-issues.js';

function issueOf(item: PdfIdentityIssue['itemTitle']): PdfIdentityIssue {
  return { attachment: { libraryId: 1, itemKey: 'PDF' }, itemTitle: item, itemDoi: null, pdfTitle: 'Different PDF title', pdfDoi: null, checkedAt: '2026-11-10T00:00:00.000Z' };
}

test('确认队列按顺序一个一个处理，两个任务不会同时弹窗', async () => {
  const order: string[] = [];
  const answers: Array<(value: PdfIdentityAnswer) => void> = [];
  const queue = createPdfConfirmationQueue({
    ask: async () => {
      order.push('ask');
      return await new Promise<PdfIdentityAnswer>(resolve => { answers.push(resolve); });
    },
    createContext: (id: string) => createMockJobContext({ jobId: id }),
  });
  const task = (id: string): PdfConfirmationTask => ({
    id,
    item: fixtureItemRef(),
    issue: issueOf(id),
    apply: async () => { order.push(`apply:${id}`); return { ok: true, message: id }; },
  });
  assert.deepEqual(queue.enqueue(task('a')), { queued: true, position: 1 });
  assert.deepEqual(queue.enqueue(task('b')), { queued: true, position: 2 });
  assert.deepEqual(queue.enqueue(task('a')), { queued: false, position: 1 }, '相同请求不重复入队');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(order, ['ask'], '第二个任务必须等第一个窗口处理完');
  assert.equal(queue.pending(), 1);
  answers[0]!('match');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(order, ['ask', 'apply:a', 'ask']);
  answers[1]!('unknown');
  await queue.idle();
  assert.deepEqual(order, ['ask', 'apply:a', 'ask', 'apply:b']);
  assert.equal(queue.pending(), 0);
});

test('已经排队的相同请求不会再排第二次', async () => {
  const queue = createPdfConfirmationQueue({
    ask: async () => new Promise<PdfIdentityAnswer>(() => undefined),
    createContext: (id: string) => createMockJobContext({ jobId: id }),
  });
  const task: PdfConfirmationTask = { id: 'same', item: fixtureItemRef(), issue: issueOf('t'), apply: async () => ({ ok: true, message: '' }) };
  assert.equal(queue.enqueue(task).queued, true);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(queue.enqueue(task).queued, false, '窗口已经弹出时也算排队中');
  assert.equal(queue.pending(), 0);
});

test('onSettled 抛错不会中断队列，后续任务仍会弹窗', async () => {
  const asked: string[] = [];
  const queue = createPdfConfirmationQueue({
    ask: async (issue) => {
      asked.push(String(issue.itemTitle));
      return 'unknown';
    },
    createContext: (id: string) => createMockJobContext({ jobId: id }),
    onSettled: () => {
      throw new Error('observer boom');
    },
  });
  const task = (id: string): PdfConfirmationTask => ({
    id,
    item: fixtureItemRef(),
    issue: issueOf(id),
    apply: async () => ({ ok: true, message: '' }),
  });
  queue.enqueue(task('a'));
  queue.enqueue(task('b'));
  await queue.idle();
  assert.deepEqual(asked, ['a', 'b'], '观察者异常被隔离，第二条仍然处理');
});

test('补全遇到待确认 PDF 只入队就返回，用户选择后由队列完成拆分', async () => {
  const mock = createMockServices();
  const ctx = createMockJobContext();
  const ref = fixtureItemRef();
  const attachment = { libraryId: 1, itemKey: 'PDF' };
  const identity = fixtureIdentity({ item: ref, title: 'Original article title' });
  const store = createPdfIssueStore(createMemoryPrefAccess());
  let parentID = 2;
  const pdf = { id: 3, parentID: 2, fileExists: async () => true, attachmentModificationTime: Promise.resolve(1000) };
  const parent = { id: 2, getField: (field: string) => (field === 'title' ? identity.title : identity.doi) };
  const zotero = { Items: { getByLibraryAndKeyAsync: async (_lib: number, key: string) => (key === 'PDF' ? { ...pdf, parentID } : parent) } } as unknown as RuntimeZotero;
  mock.services.storage.resolveIdentity = async () => succeeded(identity, fixtureProvenance());
  mock.services.storage.splitMismatchedPdf = async () => {
    parentID = 4;
    return succeeded(fixtureItemRef({ itemKey: 'NEWPDF' }), fixtureProvenance());
  };
  const base = { listLocalAttachments: async () => (parentID === 2 ? [{ attachment, fileExists: true, contentType: 'application/pdf' }] : []) } as unknown as FulltextGateway;
  const read = async () => ({ references: [], complete: false, pagesRead: 1, note: '', documentTitle: 'Different PDF title', identityMatched: false });
  let asked = 0;
  const answers: Array<(value: PdfIdentityAnswer) => void> = [];
  const queue = createPdfConfirmationQueue({
    ask: async () => {
      asked++;
      assert.equal(store.read(ref)?.itemTitle, identity.title, '弹窗时已经能读到待确认记录');
      return await new Promise<PdfIdentityAnswer>(resolve => { answers.push(resolve); });
    },
    createContext: (id: string) => createMockJobContext({ jobId: id }),
  });
  const flow = createPdfIdentityWorkflow(zotero, mock.services.storage, base, read, store, undefined, queue);

  // 关键：verifyItem 在窗口还没有用户选择时就已经返回，补全不会停在这里。
  const queued = await flow.verifyItem(ref, ctx);
  assert.equal(queued.pending, true, '补全不等用户');
  assert.equal(queued.hasPdf, true);
  assert.match(queued.message, /确认队列/);
  assert.equal(answers.length, 1, '窗口已弹出，但补全已继续');
  assert.ok(store.read(ref), '待确认状态要留着，界面才能显示 *');

  answers[0]!('split');
  await queue.idle();
  assert.equal(asked, 1);
  assert.equal(parentID, 4, '用户确认拆分后 PDF 移出原条目');
  assert.equal(store.read(ref), null, '拆分成功后清掉待确认记录');

  const again = await flow.verifyItem(ref, ctx);
  // 拆分后原条目不再挂这份 PDF，不会再弹确认。
  assert.equal(again.pending ?? false, false);
  assert.equal(again.hasPdf, false);
});

test('补全停止后已排队的确认仍按用户选择结束', async () => {
  const queue = createPdfConfirmationQueue({
    ask: async (_issue: PdfIdentityIssue, ctx: { signal: AbortSignal }) => (ctx.signal.aborted ? 'unknown' : 'match'),
    createContext: (id: string) => createMockJobContext({ jobId: id }),
  });
  const applied: string[] = [];
  queue.enqueue({
    id: 'x', item: fixtureItemRef(), issue: issueOf('t'),
    apply: async (_answer, ctx) => { applied.push(ctx.signal.aborted ? 'aborted' : 'ok'); return { ok: true, message: '' }; },
  });
  await queue.idle();
  assert.deepEqual(applied, ['ok'], '队列自带独立上下文，不跟随某一批补全的取消信号');
});


test('「稍后处理」把任务排到队尾，本次运行继续弹（同时仍只有一个窗口）', async () => {
  const asked: string[] = [];
  const deferred: Array<{ id: string; position: number }> = [];
  let secondAsked = false;
  const queue = createPdfConfirmationQueue({
    ask: async (issue) => {
      asked.push(String(issue.itemTitle));
      if (asked.length === 1) return 'defer';
      secondAsked = true;
      return 'match';
    },
    createContext: (id: string) => createMockJobContext({ jobId: id }),
    onDeferred: (task, position) => { deferred.push({ id: task.id, position }); },
  });
  const task = (id: string): PdfConfirmationTask => ({ id, item: fixtureItemRef(), issue: issueOf(id), apply: async () => ({ ok: true, message: id }) });
  queue.enqueue(task('a'));
  queue.enqueue(task('b'));
  await queue.idle();
  assert.deepEqual(asked, ['a', 'b', 'a'], 'a 稍后处理后先让 b，再回来问 a');
  assert.ok(secondAsked);
  assert.deepEqual(deferred.map((entry) => entry.id), ['a']);
  assert.equal(deferred[0]!.position, 2, '排到队尾后前面还有 b，本次排第 2 位');
});

test('多次「稍后处理」达到上限后保留待确认，不再无限重弹', async () => {
  let asks = 0;
  let applied = 0;
  const queue = createPdfConfirmationQueue({
    ask: async () => { asks += 1; return 'defer'; },
    createContext: (id: string) => createMockJobContext({ jobId: id }),
    maxDeferrals: 2,
  });
  queue.enqueue({ id: 'x', item: fixtureItemRef(), issue: issueOf('x'), apply: async () => { applied += 1; return { ok: true, message: '' }; } });
  await queue.idle();
  assert.equal(asks, 2, '最多问 2 次（首次 + 重新排队 1 次）');
  assert.equal(applied, 0, '稍后处理不执行 apply，保留待确认');
  assert.equal(queue.pending(), 0);
});
