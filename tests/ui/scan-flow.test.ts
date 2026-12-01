import {notFound} from '../../src/contracts/results.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAbstractCandidate } from '../../src/contracts/abstract.js';
import { createProviderError } from '../../src/contracts/errors.js';
import type { ItemRef } from '../../src/contracts/identity.js';
import type { JobContext } from '../../src/contracts/jobs.js';
import type { MockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { failed, succeeded } from '../../src/contracts/results.js';
import { renderAbstractCell, renderFulltextCell } from '../../src/ui/display.js';
import { createScanController, validateManualAbstract, type ScanController } from '../../src/ui/scan-controller.js';
import { canRun, canScan, statusLine } from '../../src/ui/scan-state.js';
import { createFieldSelection } from '../../src/ui/types.js';

const provenance = fixtureProvenance({ provider: 'crossref' });
const candidateText = '候选摘要正文，用于离线流程测试。'.repeat(4);
const items: ItemRef[] = ['K1', 'K2', 'K3'].map((itemKey) => fixtureItemRef({ itemKey }));

interface Harness {
  controller: ScanController;
  mock: ReturnType<typeof createMockServices>;
  context: () => MockJobContext | null;
  counters: { writeAbstract: number; writeCitationGraph: number; writeMetrics: number };
}

function setup(controllerOptions: { cancelWatchdogMs?: number } = {}): Harness {
  const mock = createMockServices({
    identity: {
      resolve: async (ref: ItemRef, _ctx: JobContext) =>
        succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}` }), provenance),
      resolveJournal: async () => succeeded(fixtureIdentity().journal, provenance),
    },
    abstract: {
      findAbstract: async (identity, _ctx) => {
        if (identity.item?.itemKey === 'K2') {
          return failed(createProviderError({ status: 503, message: '来源暂不可用', provider: 'crossref' }));
        }
        return succeeded(
          createAbstractCandidate({ identity, text: candidateText, provenance }),
          provenance,
        );
      },
    },
  });

  const counters = { writeAbstract: 0, writeCitationGraph: 0, writeMetrics: 0 };
  const originalAbstract = mock.services.storage.writeAbstract;
  mock.services.storage.writeAbstract = async (request, ctx) => {
    counters.writeAbstract += 1;
    return originalAbstract(request, ctx);
  };
  const originalGraph = mock.services.storage.writeCitationGraph;
  mock.services.storage.writeCitationGraph = async (graph, ctx) => {
    counters.writeCitationGraph += 1;
    return originalGraph(graph, ctx);
  };
  const originalMetrics = mock.services.storage.writeMetrics;
  mock.services.storage.writeMetrics = async (metrics, ctx) => {
    counters.writeMetrics += 1;
    return originalMetrics(metrics, ctx);
  };

  let latestContext: MockJobContext | null = null;
  const controller = createScanController({
    ...controllerOptions,
    services: mock.services,
    label: (item) => `文献 ${item.itemKey}`,
    now: () => '2026-01-02T03:04:05.000Z',
    initialFields: createFieldSelection({ citations: true }),
    createContext: (jobId, signal, onProgress) => {
      const ctx = createMockJobContext({ jobId, signal, reportProgress: onProgress });
      latestContext = ctx;
      return ctx;
    },
  });
  controller.setScope({ mode: 'selected_items', items, collection: null });
  return { controller, mock, counters, context: () => latestContext };
}

describe('补全窗口：范围 → 扫描 → 预览 → 执行', () => {
  it('扫描只读，预览显示缺口与计划，执行按计划写入', async () => {
    const harness = setup();
    const { controller, mock, counters } = harness;
    assert.equal(canScan(controller.state), true);
    assert.equal(canRun(controller.state), false);

    await controller.scan();
    const preview = controller.state;
    // v1.7.0：预览并入 paused + awaiting_confirmation。
    assert.equal(preview.phase, 'paused');
    assert.equal(preview.pauseReason, 'awaiting_confirmation');
    assert.equal(preview.rows.length, 3);
    assert.equal(counters.writeAbstract, 0, '扫描阶段不得写入');
    assert.equal(counters.writeCitationGraph, 0);
    assert.equal(statusLine(preview), '');

    const failedRow = preview.rows.find((row) => row.label.endsWith('K2'));
    const okRow = preview.rows.find((row) => row.label.endsWith('K1'));
    assert.ok(failedRow && okRow);

    const failedCell = renderAbstractCell(failedRow.abstract, failedRow.existingAbstract);
    const emptyCell = renderFulltextCell(failedRow.fulltext);
    assert.equal(failedCell.tone, 'failure');
    assert.match(failedCell.text, /来源服务器错误/);
    // 全文列不查询来源：扫描阶段保持 not_requested，下载只走右键「查找全文」。
    assert.equal(emptyCell.tone, 'unqueried');
    assert.equal(emptyCell.text, '');
    assert.notEqual(failedCell.text, emptyCell.text);

    assert.equal(canRun(controller.state), true);
    await controller.run();
    const done = controller.state;
    assert.equal(done.phase, 'completed');
    assert.equal(counters.writeAbstract, 2, 'K2 摘要失败，只写 K1/K3');
    assert.equal(counters.writeCitationGraph, 6, '每篇两个方向');
    assert.equal(counters.writeMetrics, 0, 'mock 返回空指标，不写入');
    assert.equal(done.summary?.written, 5);
    assert.equal(done.summary?.failed, 0);
    assert.equal(mock.recorder.countOf('abstract', 'findAbstract'), 3);
    assert.equal(mock.recorder.countOf('fulltext', 'findFulltext'), 0, '补全不再查询全文来源');
    assert.ok((harness.context()?.progressUpdates.length ?? 0) > 0);
  });

  it('已有摘要的条目仍然检查并补齐其他缺失项', async () => {
    const { controller, mock, counters } = setup();
    mock.services.storage.resolveIdentity = async (ref: ItemRef) =>
      succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}` }), provenance);
    const originalReadAbstract = mock.services.storage.readAbstract;
    mock.services.storage.readAbstract = async (ref, ctx) =>
      ref.itemKey === 'K1'
        ? succeeded({ text: '这是库里已有的摘要正文。'.repeat(8), provenance, schemaVersion: '1.0.0' }, provenance)
        : originalReadAbstract(ref, ctx);

    await controller.refreshLocal();
    const k1 = controller.state.rows.find((row) => row.item.itemKey === 'K1');
    assert.ok(k1?.existingAbstract, '本地视图应读到已有摘要');

    await controller.fillGaps();
    assert.equal(counters.writeAbstract, 1, 'K1 已有摘要不写，K2 失败，只写 K3');
    assert.ok(counters.writeCitationGraph > 0, 'K1 的引文仍要补，不能因为已有摘要整条跳过');
    assert.equal(mock.recorder.countOf('metrics', 'lookupJournal'), 9, 'Top、分区、IF分别按列查询缺失项');
  });

  it('重载本地状态时条目集合与顺序不变，读失败的那条沿用上次结果', async () => {
    const { controller, mock } = setup();
    let failK2 = false;
    mock.services.storage.resolveIdentity = async (ref: ItemRef) => {
      if (failK2 && ref.itemKey === 'K2') throw new Error('identity boom');
      return succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}` }), provenance);
    };

    await controller.refreshLocal();
    assert.deepEqual(
      controller.state.rows.map((row) => row.item.itemKey),
      ['K1', 'K2', 'K3'],
    );
    const beforeK2 = controller.state.rows.find((row) => row.item.itemKey === 'K2');
    assert.equal(beforeK2?.identity.status, 'success');

    failK2 = true;
    await controller.refreshLocal();
    assert.deepEqual(
      controller.state.rows.map((row) => row.item.itemKey),
      ['K1', 'K2', 'K3'],
      '读取失败不应让条目消失或换序',
    );
    const afterK2 = controller.state.rows.find((row) => row.item.itemKey === 'K2');
    assert.equal(afterK2?.identity.status, 'success', '应沿用上一次读到的数据');
    assert.equal(afterK2?.label, beforeK2?.label);
  });

  it('打开即载入本地状态（不联网），补充缺失一次完成查询与写入', async () => {
    const { controller, mock, counters } = setup();
    mock.services.storage.resolveIdentity = async (ref: ItemRef) =>
      succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}` }), provenance);

    await controller.refreshLocal();
    const local = controller.state;
    assert.equal(local.phase, 'paused');
    assert.equal(local.pauseReason, 'awaiting_confirmation');
    assert.equal(local.rows.length, 3);
    assert.equal(mock.recorder.countOf('abstract', 'findAbstract'), 0, '载入本地状态不得联网');
    assert.equal(mock.recorder.countOf('fulltext', 'findFulltext'), 0);
    assert.equal(counters.writeAbstract, 0);
    assert.equal(statusLine(local), '');

    await controller.fillGaps();
    assert.equal(counters.writeAbstract, 2, 'K2 失败，只写 K1/K3');
    // 逐篇读取、写入和刷新后保留完成状态。
    assert.equal(controller.state.phase, 'completed');
    assert.equal(mock.recorder.countOf('abstract', 'findAbstract'), 3);
  });

  it('修改字段会作废预览，避免新旧配置混用', async () => {
    const { controller } = setup();
    await controller.scan();
    assert.equal(controller.state.phase, 'paused');
    controller.toggleField('metrics', false);
    assert.equal(controller.state.phase, 'idle');
    assert.equal(controller.state.rows.length, 3, '改变处理字段保留文献列表');
    assert.match(controller.state.messages.at(-1)?.text ?? '', /重新扫描/);
    controller.resetOptions();
    assert.equal(controller.state.fields.metrics, true, '恢复默认选项后字段回到默认');
  });
});

describe('补全窗口：取消与重试', () => {
  it('一键信息补全保持列表并逐篇刷新，第二篇等待时第一篇已显示新摘要', async () => {
    const { controller, mock } = setup();
    const saved = new Map<string, string>();
    mock.services.storage.readAbstract = async ref => succeeded({ text: saved.get(ref.itemKey) ?? null, provenance, schemaVersion: '1.0.0' }, provenance);
    const write = mock.services.storage.writeAbstract;
    mock.services.storage.writeAbstract = async (request, ctx) => {
      const result = await write(request, ctx);
      if (result.value?.status === 'written') saved.set(request.item.itemKey, request.text);
      return result;
    };
    let releaseSecond!: () => void;
    let reachedSecond!: () => void;
    const secondWaiting = new Promise<void>(resolve => { reachedSecond = resolve; });
    const gate = new Promise<void>(resolve => { releaseSecond = resolve; });
    mock.services.abstract.findAbstract = async identity => {
      if (identity.item?.itemKey === 'K2') { reachedSecond(); await gate; }
      return succeeded(createAbstractCandidate({ identity, text: candidateText, provenance }), provenance);
    };
    await controller.refreshLocal();
    const updates: Array<{ count: number; total: number; completed: number }> = [];
    controller.subscribe(state => updates.push({ count: state.rows.length, total: state.progress.total, completed: state.progress.completed }));
    const running = controller.fillGaps();
    await secondWaiting;
    assert.equal(controller.state.activeItemKey, '1/K2');
    assert.equal(controller.state.progress.completed, 1);
    assert.equal(controller.state.rows[0]?.existingAbstract, candidateText);
    assert.deepEqual(controller.state.rows.map(row => row.item.itemKey), ['K1', 'K2', 'K3']);
    releaseSecond();
    await running;
    assert.ok(updates.every(update => update.count === 3 && update.total === 3));
    assert.equal(controller.state.progress.completed, 3);
    assert.equal(controller.state.activeItemKey, null);
    assert.equal(controller.state.phase, 'completed');
  });

  it('一键补全停止后不处理下一条，也不清空当前列表', async () => {
    const { controller, mock, counters } = setup();
    await controller.refreshLocal();
    mock.services.abstract.findAbstract = async identity => {
      controller.cancel();
      return succeeded(createAbstractCandidate({ identity, text: candidateText, provenance }), provenance);
    };
    await controller.fillGaps();
    assert.equal(controller.state.phase, 'cancelled');
    assert.equal(controller.state.rows.length, 3);
    assert.equal(counters.writeAbstract, 0);
  });
  it('取消后不再发起任何写入，重试只补未完成项', async () => {
    const harness = setup();
    const { controller, counters, mock } = harness;
    const original = mock.services.storage.writeAbstract;
    let first = true;
    mock.services.storage.writeAbstract = async (request, ctx) => {
      const result = await original(request, ctx);
      if (first) {
        first = false;
        controller.cancel();
      }
      return result;
    };

    await controller.scan();
    assert.equal(controller.state.phase, 'paused');
    await controller.run();

    const cancelled = controller.state;
    assert.equal(cancelled.phase, 'cancelled');
    assert.equal(counters.writeAbstract, 1);
    assert.equal(counters.writeCitationGraph, 0);
    assert.ok((cancelled.summary?.pending ?? 0) > 0);

    const before = { ...counters };
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(counters, before, '取消后不得有新的写入');

    await controller.retry();
    const retried = controller.state;
    assert.equal(retried.phase, 'completed');
    assert.equal(counters.writeAbstract, 3);
    assert.equal(counters.writeCitationGraph, 6);
    assert.equal(retried.summary?.written, 5);
    assert.equal(retried.summary?.pending, 0);
  });

  it('扫描阶段取消后不再继续抓取后续条目', async () => {
    const mock = createMockServices({
      identity: {
        resolve: async (ref: ItemRef, _ctx: JobContext) =>
          succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}` }), provenance),
        resolveJournal: async () => succeeded(fixtureIdentity().journal, provenance),
      },
      abstract: {
        findAbstract: async (identity, _ctx) => {
          if (identity.item?.itemKey === 'K2') controller.cancel();
          return succeeded(createAbstractCandidate({ identity, text: candidateText, provenance }), provenance);
        },
      },
    });
    const controller = createScanController({
      services: mock.services,
      label: (item) => `文献 ${item.itemKey}`,
      now: () => '2026-01-02T03:04:05.000Z',
      createContext: (jobId, signal, onProgress) =>
        createMockJobContext({ jobId, signal, reportProgress: onProgress }),
    });
    controller.setScope({ mode: 'selected_items', items, collection: null });
    await controller.scan();
    // 取消扫描是终态 cancelled，不再回到 idle（idle 只表示“尚未开始/已作废”）。
    assert.equal(controller.state.phase, 'cancelled');
    assert.equal(controller.state.rows.length, 0);
    assert.equal(mock.recorder.countOf('abstract', 'findAbstract'), 2, 'K3 不应被扫描');
    assert.equal(mock.recorder.countOf('fulltext', 'findFulltext'), 0, '补全不查询全文来源');
    assert.equal(mock.recorder.countOf('storage', 'writeAbstract'), 0);
  });

  it('停止超时后界面恢复，不再永久停在“正在停止…”', async () => {
    const { controller, mock } = setup({ cancelWatchdogMs: 20 });
    // 模拟不响应 abort 的服务：fillGaps 会一直等它。
    mock.services.identity.resolve = () => new Promise<never>(() => undefined);
    const pending = controller.fillGaps();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(controller.state.phase, 'running');

    controller.cancel();
    assert.equal(controller.state.phase, 'cancelling');
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(controller.state.phase, 'failed');
    assert.match(controller.state.messages.at(-1)?.text ?? '', /停止超时/);

    controller.dispose();
    void pending;
  });
});

describe('补全窗口：手动粘贴摘要', () => {
  const longText = '用户从出版社页面复制的摘要正文，足够长以通过校验。'.repeat(3);

  it('校验长度与网页代码', () => {
    assert.equal(validateManualAbstract(longText), null);
    assert.match(validateManualAbstract('') ?? '', /1–20000/);
    assert.equal(validateManualAbstract('None'), null);
    assert.match(validateManualAbstract(`${longText}<script>x</script>`) ?? '', /不要粘贴网页代码/);
    // 已有摘要也可以改：是否覆盖由并发的 expectedCurrentValue 判断，不在这里拦。
    assert.equal(validateManualAbstract(longText), null);
    // 换行归一化后长度才算准
    assert.equal(validateManualAbstract(longText.replace(/\n/g, '\r\n')), null);
  });

  it('粘贴后写入 abstractNote，并把行内摘要更新为字数', async () => {
    const harness = setup();
    const { controller, mock, counters } = harness;
    await controller.scan();
    const target = controller.state.rows.find((row) => row.item.itemKey === 'K2');
    assert.ok(target);
    assert.equal(target.existingAbstract, null);

    const before = counters.writeAbstract;
    const result = await controller.manualAbstract({
      item: target.item,
      text: `  ${longText}  `,
      sourceUrl: 'https://doi.org/10.1000/k2',
    });

    assert.equal(result.ok, true);
    assert.match(result.message, /已保存手动摘要/);
    assert.equal(counters.writeAbstract, before + 1);
    const updated = controller.state.rows.find((row) => row.item.itemKey === 'K2');
    assert.ok(updated?.existingAbstract?.includes('用户从出版社页面复制'));
    assert.equal(updated?.existingAbstract, longText);
    assert.equal(mock.recorder.countOf('storage', 'writeAbstract'), before + 1);
  });

  it('已有摘要也能直接改：编辑期间没被别处改动就覆盖写入', async () => {
    const harness = setup();
    const { controller, counters } = harness;
    const original = '库里已有摘要'.repeat(10);
    const originalReadAbstract = harness.mock.services.storage.readAbstract;
    harness.mock.services.storage.readAbstract = async (ref, ctx) =>
      ref.itemKey === 'K1'
        ? succeeded({ text: original, provenance, schemaVersion: '1.0.0' }, provenance)
        : originalReadAbstract(ref, ctx);
    await controller.refreshLocal();
    const target = controller.state.rows.find((row) => row.item.itemKey === 'K1');
    assert.equal(target?.existingAbstract, original);

    const before = counters.writeAbstract;
    const rewritten = `${longText}（用户改写过）`;
    const result = await controller.manualAbstract({
      item: target!.item,
      text: rewritten,
      sourceUrl: null,
      expectedCurrentValue: original,
    });
    assert.equal(result.ok, true);
    assert.equal(counters.writeAbstract, before + 1, '允许覆盖已有摘要');
    assert.equal(
      controller.state.rows.find((row) => row.item.itemKey === 'K1')?.existingAbstract,
      rewritten,
    );
  });

  it('打开编辑区后摘要被别处改动时只刷新，不覆盖', async () => {
    const harness = setup();
    const { controller, counters } = harness;
    const originalReadAbstract = harness.mock.services.storage.readAbstract;
    harness.mock.services.storage.readAbstract = async (ref, ctx) =>
      ref.itemKey === 'K1'
        ? succeeded({ text: '库里已有摘要'.repeat(10), provenance, schemaVersion: '1.0.0' }, provenance)
        : originalReadAbstract(ref, ctx);
    await controller.refreshLocal();
    const target = controller.state.rows.find((row) => row.item.itemKey === 'K1');

    const before = counters.writeAbstract;
    // 打开时看到的是空摘要，保存时库里已经有内容 —— 说明这期间别处补上了。
    const result = await controller.manualAbstract({
      item: target!.item,
      text: longText,
      sourceUrl: null,
      expectedCurrentValue: null,
    });
    assert.equal(result.ok, false);
    assert.match(result.message, /已在别处改动/);
    assert.equal(counters.writeAbstract, before, '不应写入');
  });

  it('写入失败时如实返回原因', async () => {
    const harness = setup();
    const { controller } = harness;
    await controller.scan();
    const target = controller.state.rows.find((row) => row.item.itemKey === 'K2');
    assert.ok(target);
    harness.mock.services.storage.writeAbstract = async () =>
      failed(createProviderError({ message: '文库只读', provider: 'storage' }));

    const result = await controller.manualAbstract({ item: target.item, text: longText, sourceUrl: null });
    assert.equal(result.ok, false);
    assert.match(result.message, /摘要未写入/);
  });

  it('预览后摘要被自动补齐时刷新实际值，不覆盖、不再使用过期预览', async () => {
    const { controller, mock, counters } = setup();
    await controller.refreshLocal();
    const target = controller.state.rows.find(row => row.item.itemKey === 'K2')!;
    const saved = '自动抓取已写入的真实摘要'.repeat(8);
    mock.services.storage.readAbstract = async () => succeeded({text:saved,provenance,schemaVersion:'1.0.0'}, provenance);
    const before = counters.writeAbstract;
    const result = await controller.manualAbstract({item:target.item,text:longText,sourceUrl:null});
    assert.equal(result.ok,false);
    assert.match(result.message,/已在别处改动/);
    assert.equal(counters.writeAbstract,before);
    assert.equal(controller.state.rows.find(row => row.item.itemKey === 'K2')!.existingAbstract,saved);
  });
});

it('一个条目按表头从左到右检查缺失列，再处理下一条目',async()=>{
 const {controller,mock}=setup();const order:string[]=[];
 mock.services.abstract.findAbstract=async identity=>{order.push(identity.item!.itemKey+':abstract');return notFound()};
 mock.services.citations.statistics=async identity=>{const label=controller.state.progress.currentLabel??'';order.push(identity.item!.itemKey+':'+(label.endsWith('被引')?'citing':'references'));return notFound()};
 mock.services.affiliation.findAffiliation=async identity=>{const label=controller.state.progress.currentLabel??'';order.push(identity.item!.itemKey+':'+(label.endsWith('国家')?'country':'institution'));return notFound()};
 mock.services.metrics.lookupJournal=async()=>{const label=controller.state.progress.currentLabel??'',key=controller.state.activeItemKey!.split('/').at(-1)!;order.push(key+':'+(label.endsWith('Top')?'top':label.endsWith('IF')?'if':'quartile'));return notFound()};
 await controller.fillGaps();
 // 全文列只做本地检测，不产生来源查询；其余列仍按表头顺序逐篇执行。
 const columns=['abstract','citing','references','top','country','institution','quartile','if'];
 assert.deepEqual(order,['K1','K2','K3'].flatMap(k=>columns.map(c=>k+':'+c)));controller.dispose();
});
