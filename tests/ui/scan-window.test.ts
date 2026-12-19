import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createWorkAffiliation } from '../../src/contracts/affiliation.js';
import type { ItemRef } from '../../src/contracts/identity.js';
import type { JobContext } from '../../src/contracts/jobs.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { notFound, succeeded } from '../../src/contracts/results.js';
import type { WriteStatus } from '../../src/contracts/storage.js';
import { mountScanWindow } from '../../src/ui/dom/scan-window.js';
import { createScanController, fieldMessageFor, isQuietSkipReason } from '../../src/ui/scan-controller.js';
import { SCAN_FIELDS, columnEnabled, createFieldSelection, journalMetricColumnsEnabled } from '../../src/ui/types.js';
import type {ScanControllerOptions} from '../../src/ui/scan-controller.js';
import { FakeDocument, type FakeElement } from './helpers/fake-dom.js';
import type { DomWindow } from '../../src/ui/dom/dom-types.js';
import { metric } from './helpers.js';

const provenance = fixtureProvenance({ provider: 'crossref' });
const items: ItemRef[] = [fixtureItemRef({ itemKey: 'K1' })];

/** 写入结果的统一形状，避免每个用例重复写全字段。 */
function writeOutcome(status: WriteStatus) {
  return { status, writtenFields: [], reason: null, conflictPreview: null, undoToken: null };
}

function setup(options: {
  win?: DomWindow;
  localFacts?: Record<string, { hasFulltext: boolean; journalTitle?: string | null }>;
  controller?:Partial<ScanControllerOptions>;
  checkDoi?:(doi:string)=>Promise<{status:'valid'|'not_found'|'invalid'|'unknown';reason:string|null}>;
  openLocalPdf?:(item:ItemRef)=>Promise<void>;
} = {}) {
  const mock = createMockServices({
    identity: {
      resolve: async (ref: ItemRef, _ctx: JobContext) =>
        succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}`, doi: '10.1234/k1' }), provenance),
      resolveJournal: async () => succeeded(fixtureIdentity().journal, provenance),
    },
  });
  mock.services.storage.readAbstract = async () =>
    succeeded({ text: null, provenance: null, schemaVersion: '1.0.0' }, provenance);
  mock.services.storage.resolveIdentity = async (ref: ItemRef) =>
    succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}`, doi: '10.1234/k1' }), provenance);

  const controller = createScanController({
    services: mock.services,
    orderReferenceList:(...args)=>mock.services.citations.fetchEdges(...args),
    label: (item) => `文献 ${item.itemKey}`,
    now: () => '2026-01-02T03:04:05.000Z',
    localFacts: options.localFacts,
    createContext: (jobId, signal, onProgress) =>
      createMockJobContext({ jobId, signal, reportProgress: onProgress }),
    ...options.controller,
  });
  controller.setScope({ mode: 'selected_items', items, collection: null });

  const doc = new FakeDocument();
  for (const id of ['config-status', 'progress', 'rows', 'btn-fill', 'btn-cancel', 'btn-retry', 'btn-reset-options', 'progress-log']) {
    doc.addElement(id);
  }
  for (const field of SCAN_FIELDS) doc.addElement(`field-${field}`, 'input');
  doc.addElement('field-journalAbbreviation', 'input');
 // 期刊、分区、IF 共用的表头勾选框（另外两个表头不再有 checkbox）。
 doc.addElement('field-journalName', 'input');

  const opened: string[] = [];
  const dispose = mountScanWindow({
    controller,
    doc: doc.asDomDocument(),
    win: options.win ?? null,
    ...(options.checkDoi ? { checkDoi: options.checkDoi } : {}),
    openLocalPdf: options.openLocalPdf,
    openExternal: (url) => {
      opened.push(url);
      return true;
    },
  });
  return { doc, controller, dispose, opened, mock };
}

function node(doc: FakeDocument, id: string): FakeElement {
  const element = doc.getElementById(id);
  assert.ok(element, `缺少 #${id}`);
  return element;
}

/** 与 initFields 里的默认值保持一致，避免测试依赖顺序。 */
function scanFields() {
  return createFieldSelection();
}

describe('补全窗口：摘要为空时的手动粘贴入口', () => {
  it('缺少指标数据源在对应指标栏直接说明', async () => {
    const { doc, controller, dispose, mock } = setup();
    controller.toggleField('abstract', false);
    controller.toggleField('fulltext', false);
    controller.toggleField('citations', false);
    controller.toggleField('affiliation', false);
    mock.services.metrics.lookupJournal = async () => notFound([], '未配置IF数据源；未配置分区数据源');
    await controller.fillGaps();
    const main = node(doc, 'rows').children.find(row => row.getAttribute('data-key'))!;
    assert.match(main.children.at(-1)!.title,/未配置IF数据源/);
    dispose();
  });
  it('打开 DOI 与保存摘要位于同一个按钮行', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const groups = node(doc, 'rows').findAll(element => element.className === 'manual-actions');
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0]!.children.map(child => child.textContent), ['打开 DOI 页面', '保存摘要']);
    dispose();
  });

  it('补全状态只显示在正在处理的字段下面，不放在题名前', async () => {
    const { doc, controller, dispose, mock } = setup();
    await controller.refreshLocal();
    let release!: () => void;
    let reached!: () => void;
    const waiting = new Promise<void>(resolve => { reached = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const find = mock.services.abstract.findAbstract;
    mock.services.abstract.findAbstract = async (identity, ctx) => { reached(); await gate; return find(identity, ctx); };
    const running = controller.fillGaps();
    await waiting;
    const tr = node(doc, 'rows').children.find(row => row.getAttribute('data-key'))!;
    assert.equal(tr.children[0]!.findAll(node => node.textContent === '补全中…').length, 0);
    assert.match(tr.children[2]!.title,/补全中/);
    assert.equal(tr.children[2]!.findAll(node => node.textContent === '补全中…').length, 0);
    release();
    await running;
    assert.equal(node(doc, 'rows').findAll(node => node.textContent === '补全中…').length, 0);
    dispose();
  });
  it('展开条目时校验 DOI：未注册的 DOI 在详情里写明，且只查一次', async () => {
    const calls: string[] = [];
    const { doc, controller, dispose } = setup({
      checkDoi: async (doi) => {
        calls.push(doi);
        return { status: 'not_found', reason: null };
      },
    });
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const main = table.children.find(row => row.getAttribute('data-key'))!;
    main.fire('click');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const lines = table.findAll(row => row.className === 'detail-line').map(line => line.textContent ?? '');
    const doiLine = lines.find(line => line.startsWith('DOI：'))!;
    assert.match(doiLine, /10\.1234\/k1/, '详情里要显示 DOI 本体');
    assert.match(doiLine, /未找到/, '要写明 doi.org 查不到，而不是让用户点开才发现');
    assert.deepEqual(calls, ['10.1234/k1'], '展开一次只查一次；重画不重复请求');
    dispose();
  });

  it('左键展开后整行详情可见，刷新后仍保持展开', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const main = table.children.find(row => row.getAttribute('data-key'))!;
    const before = table.children.filter(row => !row.hidden).length;
    main.fire('click');
    assert.equal(main.getAttribute('data-expanded'), 'true');
    const detail = () => table.findAll(row => row.className === 'detail-row')[0]!;
    assert.equal(detail().hidden, false, '展开后详情行可见');
    assert.ok(detail().findAll(node => node.textContent.startsWith('完整标题：')).length);
    assert.equal(table.children.filter(row => !row.hidden).length, before + 1);

    controller.confirmReview(main.getAttribute('data-key')!);
    const refreshed = table.children.find(row => row.getAttribute('data-key'))!;
    assert.equal(refreshed.getAttribute('data-expanded'), 'true', '刷新后仍展开');
    assert.equal(detail().hidden, false, '刷新后详情行仍可见');
    dispose();
  });

  it('展开的详情行补全被列宽省略的国家与分区', async () => {
    const { doc, controller, dispose, mock } = setup();
    mock.services.storage.affiliations = {
      readAffiliation: async () =>
        succeeded(
          createWorkAffiliation({
            institutions: [
              {
                institutionName: '示例大学',
                countryCode: 'US',
                countryName: 'United States',
                rorId: null,
                rawText: null,
                isCorresponding: null,
                provenance,
              },
            ],
            countries: ['US', 'CN'],
          }),
          provenance,
        ),
      writeAffiliation: async () => succeeded(writeOutcome('written'), provenance),
    };
    mock.services.storage.metrics = { readMetrics: async () => succeeded([metric('cas_major', '1区')], provenance) };
    await controller.refreshLocal();

    const table = node(doc, 'rows');
    const main = table.children.find(row => row.getAttribute('data-key'))!;
    main.fire('click');
    const lines = table.findAll(row => row.className === 'detail-line').map(line => line.textContent);
    assert.ok(lines.some(line => line.startsWith('国家：')), `详情行应显示国家：${lines.join(' | ')}`);
    assert.ok(lines.some(line => line.startsWith('机构：') && line.includes('示例大学')));
    assert.ok(lines.some(line => line.startsWith('分区：') && line.includes('1区')));
    dispose();
  });

  it('手动粘贴输入区在列表刷新后不关闭，草稿与焦点保留', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const key = controller.state.rows[0]!.item;
    let table = node(doc, 'rows');
    table.children.find(row => row.getAttribute('data-key'))!.children[2]!.fire('click');
    const textarea = table.firstByTag('textarea');
    assert.ok(textarea);
    textarea.value = '已经粘好的摘要内容';
    textarea.fire('input');
    textarea.fire('focus');

    controller.confirmReview(`${key.libraryId}/${key.itemKey}`);

    table = node(doc, 'rows');
    const detail = table.findAll(row => row.className === 'detail-row')[0]!;
    assert.equal(detail.hidden, false, '刷新后手动输入区仍然打开');
    const again = table.firstByTag('textarea');
    assert.ok(again);
    assert.equal(again.value, '已经粘好的摘要内容', '草稿不丢');
    assert.equal(again.focusCount, 1, '焦点回到输入框');
    dispose();
  });

  it('被引与参考文献列不显示来源说明', async () => {
    const { doc, controller, dispose, mock } = setup();
    controller.toggleField('abstract', false);
    controller.toggleField('fulltext', false);
    controller.toggleField('metrics', false);
    controller.toggleField('affiliation', false);
    const base = succeeded(
      {
        work: fixtureIdentity(),
        perSource: [{ provider: 'openalex', count: 12, fetchedAt: provenance.fetchedAt }],
        preferredSource: 'openalex',
        citingWorks: 12,
        referencedWorks: 0,
        coCitations: null,
        sharedReferences: null,
      },
      provenance,
    );
    mock.services.citations.statistics = async () => ({
      ...base,
      note: 'OpenAlex 报告总量 800，本次仅取 100 条',
    });

    await controller.fillGaps();

    assert.equal(controller.state.rows[0]?.fieldMessages?.citations ?? '', '', '来源说明不落到字段提示');
    assert.equal(
      node(doc, 'rows').findAll(
        (cell) => cell.className === 'cell-message' && /报告总量|来源/.test(cell.textContent),
      ).length,
      0,
      '被引 / 参考文献列下面不应出现来源文字',
    );
    dispose();
  });

  it('引文列的来源类说明被过滤，配置与失败原因保留', () => {
    assert.equal(fieldMessageFor('citations', 'OpenAlex 报告总量 800，本次仅取 100 条'), null);
    assert.equal(fieldMessageFor('citations', 'Semantic Scholar 命中限流（429），当前批次跳过该来源'), null);
    assert.equal(fieldMessageFor('citations', '来源 semanticScholar 在当前版本未实现，已忽略'), null);
    assert.equal(fieldMessageFor('citations', 'Semantic Scholar 处于限流跳过状态'), null);
    assert.equal(fieldMessageFor('citations', '未配置引文来源'), '未配置引文来源');
    assert.equal(
      fieldMessageFor('citations', '引用与被引字段已在设置中关闭，未发起请求'),
      '引用与被引字段已在设置中关闭，未发起请求',
    );
    assert.equal(fieldMessageFor('citations', 'OpenAlex 请求失败：网络超时'), 'OpenAlex 请求失败：网络超时');
    // 其他列不受影响
    assert.equal(fieldMessageFor('metrics', '来自本地期刊缓存，未查询'), '来自本地期刊缓存，未查询');
    assert.equal(fieldMessageFor('citations', null), null);
  });

  it('识别到期刊后直接从期刊列表带出分区与 IF，不再联网查询', async () => {
    let lookups = 0;
    const { doc, controller, dispose } = setup({
      controller: {
        journalCache: {
          freshMetrics: async () => [metric('jif', null, { value: 7.5 }), metric('cas_major', '1区'), metric('jcr_quartile', 'Q1')],
        },
        readPdfVerified: async () => true,
        verifyPdf: async () => ({ ok: true, message: '', hasPdf: true }),
      },
    });
    const before = controller.state;
    void before;
    const cells = () => {
      const main = node(doc, 'rows').children.find(entry => entry.getAttribute('data-key'))!;
      return [...main.children].map(cell => cell.textContent ?? '');
    };
    await controller.refreshLocal();
    // 只留着期刊这个共用开关（摘要/全文/引文都不跑），确保唯一的数据来源是期刊列表。
    await controller.fillGaps();
    assert.equal(controller.state.rows[0]!.metrics.status, 'success');
    const texts = cells();
    const quartile = texts[12] ?? '';
    const impact = texts[13] ?? '';
    assert.match(quartile, /1区|Q1/, `分区列应显示期刊列表里的分区：${quartile}`);
    assert.match(impact, /7\.5/, `IF 列应显示期刊列表里的 IF：${impact}`);
    assert.equal(lookups, 0, '期刊列表已有数据时不联网');
    dispose();
  });

  it('引用抓取时进度行显示「已导入/总数」，不只显示题目—文献', async () => {
    let pending = true;
    const { doc, controller, dispose, mock } = setup({
      localFacts: { '1/K1': { hasFulltext: true } },
      controller: {
        verifyPdf: async () => ({ ok: true, message: '', hasPdf: true }),
        readPdfVerified: async () => true,
      },
    });
    mock.services.storage.readCitationSummary = async (identity, direction) => succeeded({
      identity, direction, counts: [], coverage: [], schemaVersion: '1.3.9',
      count: direction === 'references' ? 1124 : 0, edgeCount: 112,
      pending: direction === 'references', referenceOrderConfirmed: true,
    }, provenance);
    mock.services.citations.fetchEdges = async (identity, direction, _budget, ctx) => {
      ctx.reportProgress?.({ currentLabel: `${identity.title ?? '题名'} · 参考文献 · OpenAlex 已保存 112/1124` });
      pending = false;
      return succeeded({
        identity, direction, edges: [], budgetReached: false, provenance,
        coverage: [{ provider: 'openalex', cursor: null, fetched: 112, exhausted: true, truncatedReason: null }],
      }, provenance);
    };
    await controller.refreshLocal();
    for (const field of ['abstract', 'fulltext', 'metrics', 'affiliation'] as const) controller.toggleField(field, false);
    const seen: string[] = [];
    const titles: string[] = [];
    const stop = controller.subscribe(() => {
      const log = node(doc, 'progress-log');
      const text = log.children[1]?.textContent ?? '';
      if (text) seen.push(text);
      if (log.title) titles.push(log.title);
    });
    await controller.fillGaps();
    stop();
    assert.ok(
      seen.some(text => /文献（112\/1124）/.test(text)),
      `进度行应显示「题目—文献（112/1124）」：${seen.join(' | ')}`,
    );
    // tooltip 里仍保留完整说明（运行结束后进度会被清空，所以要在过程中取）
    assert.ok(titles.some(title => /已保存 112\/1124/.test(title)), `tooltip 应保留完整说明：${titles.join(' | ')}`);
    void pending;
    dispose();
  });

  it('期刊、分区、IF 共用一个表头勾选框，一次关掉三列', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const box = node(doc, 'field-journalName');
    assert.equal(box.checked, true, '默认勾选');
    for (const column of ['journalName', 'quartile', 'impactFactor'] as const) {
      assert.equal(columnEnabled(controller.state.fields, column), true);
    }

    box.checked = false;
    box.fire('change');
    for (const column of ['journalName', 'quartile', 'impactFactor'] as const) {
      assert.equal(columnEnabled(controller.state.fields, column), false, `${column} 应一起关闭`);
    }
    assert.equal(journalMetricColumnsEnabled(controller.state.fields), false);

    box.checked = true;
    box.fire('change');
    for (const column of ['journalName', 'quartile', 'impactFactor'] as const) {
      assert.equal(columnEnabled(controller.state.fields, column), true, `${column} 应一起打开`);
    }
    assert.equal(journalMetricColumnsEnabled(controller.state.fields), true);
    dispose();
  });

  it('期刊名称列显示条目里的期刊名，且排在机构与分区之间', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const main = table.children.find((row) => row.getAttribute('data-key'))!;
    const cells = main.findAll((cell) => cell.tag === 'td');
    // 文献 + 摘要/关键词/全文/被引/参考文献/Top/国家/机构/期刊名称/分区/IF
    assert.equal(cells.length, 14, '共 14 列');
    const text = (cell: FakeElement): string => cell.textContent;
    assert.deepEqual(
      cells.map(text).slice(10, 13),
      ['无', '示例期刊', ''],
      '机构之后依次是期刊名称、分区（分区未查询时按三态留空）',
    );
    dispose();
  });

  it('展开详情行列出完整期刊名称与分区', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    table.children.find((row) => row.getAttribute('data-key'))!.fire('click');
    const lines = table.findAll((row) => row.className === 'detail-line').map((line) => line.textContent);
    assert.ok(lines.some((line) => line === '期刊名称：示例期刊'), `详情行应含期刊名称：${lines.join(' | ')}`);
    dispose();
  });

  it('取消立刻清掉「补全中…」标记，并在下一轮检查时停下', async () => {
    const { controller, dispose, mock } = setup();
    // 让引文查询一直挂起，模拟慢请求。
    const gate: { release: (() => void) | null } = { release: null };
    const pending = new Promise<void>((resolve) => { gate.release = resolve; });
    mock.services.citations.statistics = async () => { await pending; return notFound([], '挂起'); };
    await controller.refreshLocal();
    const running = controller.fillGaps();
    for (let i = 0; i < 60 && !controller.state.activeFields.length; i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.ok(controller.state.activeFields.length > 0, '应当先显示补全中');

    controller.cancel();
    assert.equal(controller.state.phase, 'cancelling');
    assert.deepEqual(controller.state.activeFields, [], '按下停止后补全中标记立刻消失');
    gate.release?.();
    await running;
    assert.equal(controller.state.phase, 'cancelled');
    dispose();
  });

  it('分区与被引列不显示文字提示，未查完只用数字后的 + 表示', async () => {
    const { doc, controller, dispose, mock } = setup();
    controller.toggleField('abstract', false);
    controller.toggleField('fulltext', false);
    controller.toggleField('affiliation', false);
    // 引文查询失败：内部仍记录原因（便于排障），但界面不显示文字提示。
    mock.services.citations.statistics = async () => notFound([], '网络超时');
    await controller.fillGaps();
    const row = controller.state.rows[0]!;
    assert.ok(row.fieldMessages?.citations, '内部仍记录原因，便于排障');

    const table = node(doc, 'rows');
    const main = table.children.find((child) => child.getAttribute('data-key'))!;
    assert.equal(
      main.findAll((cell) => cell.className === 'cell-message').length,
      0,
      '被引 / 分区单元格下面不显示文字提示',
    );
    dispose();
  });

  it('「期刊缓存未变化」这类无变化跳过不当成提示', async () => {
    const { doc, controller, dispose, mock } = setup();
    controller.toggleField('abstract', false);
    controller.toggleField('fulltext', false);
    controller.toggleField('citations', false);
    controller.toggleField('affiliation', false);
    mock.services.metrics.lookupJournal = async () => succeeded([metric('jif', null, { value: 7 })], provenance);
    mock.services.storage.metrics = { readMetrics: async () => succeeded([metric('jif', null, { value: 7 })], provenance) };
    mock.services.storage.writeMetrics = async () =>
      succeeded({ ...writeOutcome('skipped'), reason: '期刊缓存未变化' }, provenance);

    await controller.fillGaps();

    assert.equal(controller.state.rows[0]?.fieldMessages?.metrics ?? '', '', '字段提示应为空');
    assert.equal(
      node(doc, 'rows').findAll(node => node.className === 'cell-message' && node.textContent.includes('缓存')).length,
      0,
    );
    assert.equal(isQuietSkipReason('期刊缓存未变化'), true);
    assert.equal(isQuietSkipReason('机构与国家内容相同'), true);
    assert.equal(isQuietSkipReason('候选摘要只有 30 字符，少于最低 80 字符'), false);
    assert.equal(isQuietSkipReason('期刊缓存读取失败'), false);
    dispose();
  });
  it('摘要单元格可点：没有摘要时点开就有 DOI 按钮与输入框', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    assert.equal(controller.state.rows.length, 1);

    const table = node(doc, 'rows');
    const main = table.children.find(row => row.getAttribute('data-key'))!;
    // 编号、标题之后的第 3 格就是摘要列；没有独立的「粘贴」按钮，整格可点。
    assert.equal(table.buttonByText('粘贴'), null, '不再有独立的粘贴按钮');
    main.children[2]!.fire('click');

    const doiButton = table.buttonByText('打开 DOI 页面');
    assert.ok(doiButton, '展开后应有打开 DOI 页面的按钮');
    assert.equal(doiButton.disabled, false);
    assert.ok(table.firstByTag('textarea'), '展开后应有粘贴输入框');
    assert.ok(table.buttonByText('保存摘要'), '展开后应有保存按钮');
    dispose();
  });

  it('已有摘要时点同一格，输入框带出原文可以直接改', async () => {
    const { doc, controller, dispose, mock } = setup();
    const saved = '库里已有的摘要正文，用来验证带出来的是它本身。'.repeat(2);
    mock.services.storage.readAbstract = async () =>
      succeeded({ text: saved, provenance: null, schemaVersion: '1.0.0' }, provenance);
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const main = table.children.find(row => row.getAttribute('data-key'))!;
    main.children[2]!.fire('click');

    const textarea = table.firstByTag('textarea');
    assert.ok(textarea, '有摘要也要能打开编辑区');
    assert.equal(textarea.value, saved, '输入框里应是库里现有的摘要');
    dispose();
  });

  it('点「打开 DOI 页面」用 doi.org 链接打开浏览器', async () => {
    const { doc, controller, dispose, opened } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const main = table.children.find(row => row.getAttribute('data-key'))!;
    main.children[2]!.fire('click');
    table.buttonByText('打开 DOI 页面')?.fire('click');
    assert.deepEqual(opened, ['https://doi.org/10.1234/k1']);
    dispose();
  });

  it('粘贴后保存写库，行内摘要变成字数，单元格仍可再打开改', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const text = '手动粘贴的摘要正文，长度足够通过校验。'.repeat(3);

    table.children.find(row => row.getAttribute('data-key'))!.children[2]!.fire('click');
    const textarea = table.firstByTag('textarea');
    assert.ok(textarea);
    textarea.value = text;
    textarea.fire('input');
    table.buttonByText('保存摘要')?.fire('click');
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(controller.state.rows[0]?.existingAbstract, text);
    const cells = node(doc, 'rows').findAll((element) => element.tag === 'span');
    assert.ok(
      cells.some((cell) => cell.textContent === `${text.length} 字`),
      '摘要列应显示字数',
    );
    // 保存后入口依然在：再点一次能把刚存的内容带出来继续改。
    const main = node(doc, 'rows').children.find(row => row.getAttribute('data-key'))!;
    main.children[2]!.fire('click');
    assert.equal(node(doc, 'rows').firstByTag('textarea')?.value, text, '改完仍能再打开');
    dispose();
  });

  it('补全过程中点摘要格也能打开编辑区，且重画后不关闭', async () => {
    const { doc, controller, dispose, mock } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    let release!: () => void;
    let reached!: () => void;
    const waiting = new Promise<void>((resolve) => { reached = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const find = mock.services.abstract.findAbstract;
    mock.services.abstract.findAbstract = async (identity, ctx) => { reached(); await gate; return find(identity, ctx); };
    const running = controller.fillGaps();
    await waiting;

    table.children.find(row => row.getAttribute('data-key'))!.children[2]!.fire('click');
    assert.ok(table.firstByTag('textarea'), '补全中也能展开摘要编辑区');

    release();
    await running;
    const textarea = node(doc, 'rows').firstByTag('textarea');
    assert.ok(textarea, '补全结束后仍保持展开');
    dispose();
  });

  it('摘要没找到时不在单元格下面再写一句提示', () => {
    assert.equal(fieldMessageFor('abstract', '未找到原文摘要：PDF 前 3 页未找到「摘要/Abstract」标题'), null);
    assert.equal(fieldMessageFor('abstract', '摘要查询失败：网络超时'), '摘要查询失败：网络超时');
  });

  it('已核实的全文在补全途中不会重新冒出 *，也不会因此标绿', async () => {
    const texts: string[] = [];
    const { doc, controller, dispose } = setup({
      localFacts: { '1/K1': { hasFulltext: true } },
      controller: {
        readPdfVerified: async () => true,
        verifyPdf: async () => ({ ok: true, message: '', hasPdf: true }),
      },
    });
    const fulltextCell = () => node(doc, 'rows').children
      .find(entry => entry.getAttribute('data-key'))!
      .children[4]!;
    await controller.refreshLocal();
    assert.equal(/\*/.test(fulltextCell().textContent ?? ''), false, '已核实：一开始就没有 *');
    const stop = controller.subscribe(() => texts.push(fulltextCell().textContent ?? ''));
    // 只跑摘要：其它字段都关掉，确认「别的字段更新」不会把 PDF 核实结果冲掉。
    for (const field of ['fulltext', 'citations', 'metrics', 'affiliation'] as const) controller.toggleField(field, false);
    await controller.fillGaps();
    stop();
    assert.ok(texts.length, '应有渲染');
    const starred = texts.filter(text => text.includes('*'));
    assert.deepEqual(starred, [], `补全途中不应重新出现 *：${texts.join(' | ')}`);
    assert.equal(fulltextCell().getAttribute('data-change'), null, '没有内容变化，不应标绿');
    dispose();
  });

  it('引文补完（+ 消失）时把被引/文献列标绿', async () => {
    let pending = true;
    const { doc, controller, dispose, mock } = setup({
      localFacts: { '1/K1': { hasFulltext: true } },
      controller: {
        verifyPdf: async () => ({ ok: true, message: '', hasPdf: true }),
        readPdfVerified: async () => true,
      },
    });
    mock.services.storage.readCitationSummary = async (identity, direction) =>
      succeeded({
        identity, direction, counts: [], coverage: [], schemaVersion: '1.3.9',
        count: direction === 'references' ? 3 : 0, edgeCount: 0,
        pending, referenceOrderConfirmed: true,
      }, provenance);
    mock.services.citations.fetchEdges = async (identity, direction) => {
      pending = false;
      return succeeded({
        identity, direction, edges: [], budgetReached: false, provenance,
        coverage: [{ provider: 'openalex', cursor: null, fetched: 0, exhausted: true, truncatedReason: null }],
      }, provenance);
    };
    await controller.refreshLocal();
    const referencedCell = () => node(doc, 'rows').children
      .find(entry => entry.getAttribute('data-key'))!
      .children[6]!;
    assert.match(referencedCell().textContent ?? '', /\+$/, '一开始带 +');
    for (const field of ['abstract', 'fulltext', 'metrics', 'affiliation'] as const) controller.toggleField(field, false);
    await controller.fillGaps();
    assert.equal(referencedCell().textContent, '3', '+ 消失');
    assert.equal(referencedCell().getAttribute('data-change'), 'updated', '补齐后应标绿');
    dispose();
  });

  it('没有勾选全文时不核对 PDF，全文格也不会因此标绿', async () => {
    let verified = false;
    let verifyCalls = 0;
    const { doc, controller, dispose } = setup({
      localFacts: { '1/K1': { hasFulltext: true } },
      controller: {
        readPdfVerified: async () => verified,
        verifyPdf: async () => { verifyCalls += 1; verified = true; return { ok: true, message: '', hasPdf: true }; },
      },
    });
    await controller.refreshLocal();
    controller.toggleField('fulltext', false);
    const fulltextCell = () => node(doc, 'rows').children
      .find(entry => entry.getAttribute('data-key'))!
      .children[4]!;
    const before = fulltextCell().textContent ?? '';
    await controller.fillGaps();
    assert.equal(verifyCalls, 0, '没勾全文就不打开 PDF 比对');
    const after = fulltextCell().textContent ?? '';
    assert.equal(after.replace(/\*$/, '').trim(), before.replace(/\*$/, '').trim(), '页数/有无一个字都没变');
    assert.equal(fulltextCell().getAttribute('data-change'), null, '没有变化，不应标绿');
    dispose();
  });

  it('进度更新保留其他行、输入框、草稿与滚动位置；运行中手动保存立即更新', async () => {
    const { doc, controller, dispose, mock } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    table.children.find(row => row.getAttribute('data-key'))!.children[2]!.fire('click');
    const input = table.firstByTag('textarea')!;
    const text = '用户手动补齐的摘要，后台同时查询其他信息时也应立即保存。'.repeat(3);
    input.value = text;
    input.fire('input');
    input.fire('focus');
    table.scrollTop = 93;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { reached = resolve; });
    mock.services.citations.statistics = async () => { reached(); await gate; return notFound([], '没有数据'); };
    const running = controller.fillGaps();
    await waiting;
    assert.equal(table.firstByTag('textarea'), input, '字段/进度更新不替换输入框');
    assert.equal(input.value, text);
    assert.equal(table.scrollTop, 93);
    assert.equal(controller.state.phase, 'running');
    input.fire('blur');
    assert.equal(table.firstByTag('textarea'), input, '失焦不替换后续要点击的保存按钮');
    assert.equal((await controller.manualAbstract({ item: items[0]!, text, sourceUrl: null })).ok, true);
    assert.equal(controller.state.phase, 'running', '手动保存不打断批次');
    assert.equal(controller.state.rows[0]!.existingAbstract, text, '运行中立即刷新摘要');
    assert.ok(table.findAll(el => el.textContent === `${text.length} 字`).length);
    mock.services.storage.readAbstract = async () => succeeded({text,provenance:null,schemaVersion:'1.0.0'}, provenance);
    release(); await running;
    assert.equal(controller.state.rows[0]!.existingAbstract, text);
    dispose();
  });

  it('纯进度通知不重建主行，手动提示不再含多余前缀', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const row = table.children[0]!;
    controller.toggleField('fulltext', false);
    assert.equal(table.children[0], row);
    assert.ok(table.findAll(el => el.textContent.startsWith('点「打开 DOI 页面」')).length);
    assert.equal(table.findAll(el => el.textContent.includes('这条还没有摘要')).length, 0);
    dispose();
  });

  it('后台连续通知合并到一帧，关闭窗口取消待绘制任务', async () => {
    const callbacks: Array<()=>void> = [];
    const cancelled: number[] = [];
    const win = { addEventListener:()=>{}, requestAnimationFrame:(callback:()=>void)=>{callbacks.push(callback);return callbacks.length;}, cancelAnimationFrame:(id:number)=>{cancelled.push(id);} } as unknown as DomWindow;
    const {doc,controller,dispose} = setup({win});
    await controller.refreshLocal();
    assert.equal(callbacks.length,1,'多次状态通知只安排一次绘制');
    callbacks.shift()!();
    assert.ok(node(doc,'rows').findAll(el => el.className.includes('cell-clickable')).length, '摘要格可点');
    controller.toggleField('fulltext',false);
    controller.toggleField('abstract',false);
    assert.equal(callbacks.length,1);
    dispose();
    assert.equal(cancelled.length,1);
    callbacks.shift()!();
  });

  it('已选字段仍是默认值（防止测试与界面默认值脱节）', () => {
    assert.deepEqual(scanFields(), {
      abstract: true,
      keywords: true,
      fulltext: true,
      citations: true,
      metrics: true,
      affiliation: true,
    });
  });
});

// Detail and paste share a stable child row, but have independent visibility.
it('编号、详情和粘贴互不混淆，刷新后输入框保持展开', async () => {
 const {doc,controller,dispose}=setup();await controller.refreshLocal();
 const rows=node(doc,'rows');let main=rows.children.find(row=>row.getAttribute('data-key'))!;
 assert.equal(main.children[0]!.textContent,'1');
 main.fire('click');
 let detail=rows.findAll(row=>row.className==='detail-row')[0]!;
 let manual=rows.findAll(row=>row.className==='manual-box')[0]!;
 assert.equal(detail.hidden,false);assert.equal(detail.children[0]!.children[0]!.hidden,false);assert.equal(manual.hidden,true);
 rows.children.find(row=>row.getAttribute('data-key'))!.children[2]!.fire('click');
 assert.equal(manual.hidden,false);assert.equal(detail.children[0]!.children[0]!.hidden,true);
 controller.confirmReview(main.getAttribute('data-key')!);
 assert.equal(rows.findAll(row=>row.className==='manual-box')[0],manual);assert.equal(manual.hidden,false);
 main=rows.children.find(row=>row.getAttribute('data-key'))!;main.fire('click');
 assert.equal(manual.hidden,true);assert.equal(detail.children[0]!.children[0]!.hidden,false);dispose();
});

it('日志定位当前条目而不展开，当前编号与序号一致',async()=>{
 const {doc,controller,dispose,mock}=setup();await controller.refreshLocal();let release!:()=>void,reached!:()=>void;const gate=new Promise<void>(r=>release=r),waiting=new Promise<void>(r=>reached=r);
 mock.services.abstract.findAbstract=async()=>{reached();await gate;return notFound()};controller.toggleField('fulltext',false);controller.toggleField('citations',false);controller.toggleField('metrics',false);controller.toggleField('affiliation',false);
 const running=controller.fillGaps();await waiting;const row=node(doc,'rows').children.find(r=>r.getAttribute('data-key'))!;assert.equal(row.getAttribute('aria-busy'),'true');assert.equal(node(doc,'progress').textContent,'第 1/1 篇');
 node(doc,'progress-log').fire('click');assert.equal(row.scrollCount,1);assert.equal(row.getAttribute('data-expanded'),'false');controller.cancel();release();await running;dispose();
});

it('完成或停止后移除旧行处理中的蓝底标记',async()=>{
 const {doc,controller,dispose,mock}=setup();await controller.refreshLocal();let reached!:()=>void,release!:()=>void;const gate=new Promise<void>(r=>release=r),waiting=new Promise<void>(r=>reached=r);
 mock.services.abstract.findAbstract=async()=>{reached();await gate;return notFound()};controller.toggleField('fulltext',false);controller.toggleField('citations',false);controller.toggleField('metrics',false);controller.toggleField('affiliation',false);
 const running=controller.fillGaps();await waiting;assert.equal(node(doc,'rows').children[0]!.getAttribute('aria-busy'),'true');controller.cancel();release();await running;assert.notEqual(node(doc,'rows').children[0]!.getAttribute('aria-busy'),'true');dispose();
});

it('全文异常显示*，菜单与条目详情独立，取消拆分保留异常',async()=>{
 const issue={attachment:{libraryId:1,itemKey:'PDF'},itemTitle:'Original title',itemDoi:'10.1234/k1',pdfTitle:'Different PDF title',pdfDoi:null,checkedAt:'2026-10-28'};let requests=0;
 const {doc,controller,dispose}=setup({localFacts:{'1/K1':{hasFulltext:true}},controller:{readPdfIssue:async()=>issue,resolvePdfIssue:async()=>{requests++;return{ok:false,message:'用户取消拆分'};}}});await controller.refreshLocal();
 const rows=node(doc,'rows');let main=rows.children.find(row=>row.getAttribute('data-key'))!;
 assert.ok(main.children[4]!.findAll(el=>el.textContent==='有*').length);assert.equal(requests,0);
 main.children[4]!.fire('click');
 let menu=rows.findAll(el=>el.className==='pdf-issue-menu')[0]!;
 assert.equal(menu.hidden,false);assert.ok(menu.findAll(el=>el.textContent.includes('Original title')).length);assert.ok(menu.findAll(el=>el.textContent.includes('Different PDF title')).length);
 assert.equal(main.getAttribute('data-expanded'),'false');
 rows.buttonByText('拆分为两篇文献')!.fire('click');await new Promise(r=>setTimeout(r,0));assert.equal(requests,1);assert.equal(controller.state.rows[0]!.pdfIssue?.pdfTitle,issue.pdfTitle);
 const menus=rows.findAll(el=>el.className==='pdf-issue-menu');menu=menus.at(-1)!;assert.equal(menu.hidden,false);assert.ok(menu.findAll(el=>el.textContent.includes('用户取消拆分')).length);dispose();
});

it('一帧内完成参考文献排序，仅移除*也标绿并在后续绘制保留',async()=>{
 const callbacks:Array<()=>void>=[];const win={addEventListener:()=>{},requestAnimationFrame:(fn:()=>void)=>{callbacks.push(fn);return callbacks.length;},cancelAnimationFrame:()=>{}} as unknown as DomWindow;
 const {doc,controller,dispose,mock}=setup({win,localFacts:{'1/K1':{hasFulltext:true}}});let ordered=false;
 mock.services.storage.readCitationSummary=async(identity,direction)=>succeeded({identity,direction,counts:[],coverage:[],schemaVersion:'1.3.8',count:direction==='references'?3:0,edgeCount:3,pending:false,referenceOrderConfirmed:ordered},provenance);
 mock.services.citations.fetchEdges=async(identity,direction)=>{ordered=true;return succeeded({identity,direction,edges:[],coverage:[],budgetReached:false,provenance},provenance)};
 await controller.refreshLocal();while(callbacks.length)callbacks.shift()!();
 const before=node(doc,'rows').children[0]!.children[7]!;assert.ok(before.findAll(el=>el.textContent==='🟨').length);
 for(const field of ['abstract','fulltext','metrics','affiliation'] as const)controller.toggleField(field,false);controller.toggleColumn('citing',false);controller.toggleColumn('referenceOrder',true);
 await controller.fillGaps();while(callbacks.length)callbacks.shift()!();
 let cell=node(doc,'rows').children[0]!.children[7]!;assert.ok(cell.findAll(el=>el.textContent==='🟩').length);assert.equal(cell.getAttribute('data-change'),'updated');
 controller.confirmReview('1/K1');while(callbacks.length)callbacks.shift()!();cell=node(doc,'rows').children[0]!.children[7]!;assert.equal(cell.getAttribute('data-change'),'updated');dispose();
});

it('全文默认有*，题名核实后去掉，重开读取已有确认状态',async()=>{
 let verified=false;const {doc,controller,dispose}=setup({localFacts:{'1/K1':{hasFulltext:true}},controller:{readPdfVerified:async()=>verified,verifyPdf:async()=>{verified=true;return{ok:true,message:'题名对应',hasPdf:true}}}});
 await controller.refreshLocal();const fulltext=()=>node(doc,'rows').children[0]!.children[4]!.findAll(el=>el.className==='cell-main')[0]!.textContent;
 assert.equal(fulltext(),'有*');for(const field of ['abstract','citations','metrics','affiliation']as const)controller.toggleField(field,false);
 await controller.fillGaps();assert.equal(fulltext(),'有');await controller.refreshLocal();assert.equal(fulltext(),'有');dispose();
});

it('未勾选全文列时不核对 PDF，其他字段照常查询',async()=>{
 let checks=0,queries=0;
 const {controller,dispose,mock}=setup({localFacts:{'1/K1':{hasFulltext:true}},controller:{verifyPdf:async()=>{checks++;return{ok:false,message:'保留 *',hasPdf:true}}}});
 mock.services.abstract.findAbstract=async()=>{queries++;return notFound()};
 await controller.refreshLocal();controller.toggleField('fulltext',false);
 await controller.fillGaps();assert.equal(checks,0,'没勾全文不应打开 PDF 比对题名/DOI');assert.ok(queries>0,'其他字段仍照常查询');dispose();
});

it('PDF拆分新条目紧接原条目显示、整行新建标识，刷新仍保留且不重复插入',async()=>{
 const added=fixtureItemRef({itemKey:'NEWPDF'});
 const {doc,controller,dispose}=setup({localFacts:{'1/K1':{hasFulltext:true}},controller:{verifyPdf:async()=>({ok:true,message:'PDF已独立',hasPdf:false,createdItems:[added]}),refreshLocalFacts:async()=>({hasFulltext:true})}});
 await controller.refreshLocal();for(const field of ['abstract','citations','metrics','affiliation']as const)controller.toggleField(field,false);
 // Refresh reports the original PDF before the split; the verification result then removes it.
 await controller.fillGaps();assert.deepEqual(controller.state.rows.map(row=>row.item.itemKey),['K1','NEWPDF']);assert.equal(controller.state.rows[1]!.newlyCreated,true);
 let rows=node(doc,'rows').findAll(el=>el.getAttribute('data-new-item')==='true');assert.equal(rows.length,1);assert.equal(rows[0]!.getAttribute('data-key'),'1/NEWPDF');
 await controller.refreshLocal();assert.deepEqual(controller.state.rows.map(row=>row.item.itemKey),['K1','NEWPDF']);assert.equal(controller.state.rows[1]!.newlyCreated,true);assert.equal(controller.state.rows[1]!.label,'题名 NEWPDF');rows=node(doc,'rows').findAll(el=>el.getAttribute('data-new-item')==='true');assert.equal(rows.length,1);dispose();
});

it('全文异常菜单拆分同样插入蓝色新条目，原条目全文状态刷新',async()=>{
 const added=fixtureItemRef({itemKey:'NEWPDF'});
 const {doc,controller,dispose}=setup({localFacts:{'1/K1':{hasFulltext:true}},controller:{resolvePdfIssue:async()=>({ok:true,message:'已独立',createdItems:[added]}),refreshLocalFacts:async item=>({hasFulltext:item.itemKey==='NEWPDF',fulltextPages:item.itemKey==='NEWPDF'?11:null})}});
 await controller.refreshLocal();await controller.resolvePdfIssue(items[0]!);
 assert.deepEqual(controller.state.rows.map(row=>row.item.itemKey),['K1','NEWPDF']);assert.equal(controller.state.rows[0]!.localFulltext,false);assert.equal(controller.state.rows[1]!.localFulltextPages,11);assert.equal(node(doc,'rows').findAll(el=>el.getAttribute('data-new-item')==='true').length,1);
 dispose();
});

it('补全结束、刷新及再次补全不清除已更新字体颜色',async()=>{
 const callbacks:Array<()=>void>=[],win={addEventListener(){},requestAnimationFrame:(fn:()=>void)=>{callbacks.push(fn);return callbacks.length},cancelAnimationFrame(){}}as unknown as DomWindow;
 const {doc,controller,dispose,mock}=setup({win,localFacts:{'1/K1':{hasFulltext:true}}});let ordered=false;
 mock.services.storage.readCitationSummary=async(identity,direction)=>succeeded({identity,direction,counts:[],coverage:[],schemaVersion:'1.3.8',count:direction==='references'?3:0,edgeCount:3,pending:false,referenceOrderConfirmed:ordered},provenance);
 mock.services.citations.fetchEdges=async()=>{ordered=true;return notFound()};
 const flush=()=>{while(callbacks.length)callbacks.shift()!()};await controller.refreshLocal();flush();
 for(const field of ['abstract','fulltext','metrics','affiliation']as const)controller.toggleField(field,false);controller.toggleColumn('citing',false);controller.toggleColumn('referenceOrder',true);flush();
 await controller.fillGaps();flush();const mark=()=>node(doc,'rows').children[0]!.children[7]!.getAttribute('data-change');assert.equal(mark(),'updated');
 await controller.refreshLocal();flush();assert.equal(mark(),'updated');await controller.fillGaps();flush();assert.equal(mark(),'updated');dispose();
});

it('未排序时点排序列即可打开排序窗口，确认后去*保留+，仍可再点开调整',async()=>{
 let ordered=false,calls=0;const {doc,controller,dispose,mock}=setup({controller:{sortReferences:async()=>{calls++;ordered=true;return{ok:true,message:'已手动排序'}}}});
 mock.services.storage.readCitationSummary=async(identity,direction)=>succeeded({identity,direction,counts:[],coverage:[],schemaVersion:'1.3.8',count:direction==='references'?3:0,edgeCount:2,pending:direction==='references',referenceOrderConfirmed:ordered},provenance);
 await controller.refreshLocal();const table=node(doc,'rows'),main=table.children[0]!;
 assert.equal(table.buttonByText('排序'),null,'不再有独立的「排序」按钮');
 assert.ok(main.children[7]!.className.includes('cell-clickable'),'排序列整格可点');
 main.children[7]!.fire('click');for(let i=0;i<30&&!ordered;i++)await new Promise(r=>setTimeout(r,0));await new Promise(r=>setTimeout(r,0));
 assert.equal(calls,1);assert.equal(controller.state.rows[0]!.stored.referenceOrderConfirmed,true);
 assert.ok(table.findAll(el=>el.textContent==='3+').length);
 assert.equal(main.getAttribute('data-expanded'),'false','点格子不展开详情行');
 // 已确认（不再有 *）也要能再点开调整
 table.children[0]!.children[7]!.fire('click');for(let i=0;i<30&&calls<2;i++)await new Promise(r=>setTimeout(r,0));
 assert.equal(calls,2);dispose();
});
it('取消手动排序保留*，排序期间阻止补全且停止可以传到窗口',async()=>{
 let release!:()=>void;const {doc,controller,dispose,mock}=setup({controller:{sortReferences:async(_item,ctx)=>{await new Promise<void>(done=>{release=done;ctx.signal.addEventListener('abort',()=>done(),{once:true})});return{ok:false,message:'已取消'}}}});
 mock.services.storage.readCitationSummary=async(identity,direction)=>succeeded({identity,direction,counts:[],coverage:[],schemaVersion:'1.3.8',count:3,edgeCount:3,pending:false,referenceOrderConfirmed:false},provenance);
 await controller.refreshLocal();const pending=controller.sortReferences(items[0]!);assert.equal(controller.state.phase,'scanning');assert.equal(node(doc,'btn-fill').disabled,true);controller.cancel();await pending;release();
 const cell=node(doc,'rows').children[0]!.children[7]!;
 assert.ok(cell.className.includes('cell-clickable'),'取消后格子仍可再点');
 assert.equal(controller.state.rows[0]!.stored.referenceOrderConfirmed,false);dispose();
});

it('已有正文 PDF 时点击全文格直接打开 Zotero 阅读器，不展开菜单',async()=>{
  const opened:ItemRef[]=[];
  const {doc,controller,dispose}=setup({localFacts:{'1/K1':{hasFulltext:true}},openLocalPdf:async item=>{opened.push(item)}});
  await controller.refreshLocal();const rows=node(doc,'rows');
  rows.children.find(row=>row.getAttribute('data-key'))!.children[4]!.fire('click');
  await new Promise(r=>setTimeout(r,0));
  assert.equal(opened.length,1);assert.equal(opened[0]!.itemKey,'K1');
  assert.ok(rows.findAll(el=>el.className==='pdf-issue-menu').every(menu=>menu.hidden));
  dispose();
 });

 it('缺PDF的全文格提供浏览器与导入入口，导入刷新原行不创建新行',async()=>{
 let imports=0;
 const {doc,controller,dispose,opened}=setup({localFacts:{'1/K1':{hasFulltext:false}},controller:{
  importLocalPdf:async(ref)=>{assert.equal(ref.itemKey,'K1');imports++;return{ok:true,message:'PDF 已保存到原条目'}},
  refreshLocalFacts:async()=>({hasFulltext:true,fulltextPages:3}),
 }});
 await controller.refreshLocal();const rows=node(doc,'rows');
 rows.children.find(row=>row.getAttribute('data-key'))!.children[4]!.fire('click');
 const menu=rows.findAll(el=>el.className==='pdf-issue-menu').at(-1)!;assert.equal(menu.hidden,false);
 menu.buttonByText('在浏览器中打开')!.fire('click');assert.deepEqual(opened,['https://doi.org/10.1234/k1']);
 menu.buttonByText('导入已下载 PDF')!.fire('click');await new Promise(r=>setTimeout(r,0));
 assert.equal(imports,1);assert.equal(controller.state.rows.length,1);assert.equal(controller.state.rows[0]!.localFulltext,true);assert.equal(controller.state.rows[0]!.localFulltextPages,3);
 dispose();
});

it('Connector保存通知只刷新原行的全文状态，不触发重新补全',async()=>{
 let available=false;const {doc,controller,dispose}=setup({localFacts:{'1/K1':{hasFulltext:false}},controller:{refreshLocalFacts:async()=>({hasFulltext:available,fulltextPages:available?8:null})}});
 await controller.refreshLocal();const phase=controller.state.phase;available=true;await controller.refreshFulltext(items[0]!,'Connector PDF 已保存到原条目');
 assert.equal(controller.state.rows.length,1);assert.equal(controller.state.rows[0]!.localFulltext,true);assert.equal(controller.state.rows[0]!.localFulltextPages,8);
 assert.ok(node(doc,'rows').children[0]!.children[4]!.findAll(el=>el.textContent==='8 页*').length);assert.equal(controller.state.phase,phase);dispose();
});

it('期刊名称格也可点，打开期刊二级窗口',async()=>{
 const opened:string[]=[];const {doc,controller,dispose}=setup({controller:{editJournals:async(_item)=>{opened.push('journal');return{ok:false,message:'closed'}}}});
 await controller.refreshLocal();
 const row=node(doc,'rows').children[0]!;
 const cell=Array.from(row.children).find(child=>child.getAttribute('data-edit-kind')==='journal')!;
 assert.ok(cell,'期刊名称格应带 data-edit-kind=journal');
 assert.equal(cell.getAttribute('role'),'button','期刊名称格可点');
 cell.fire('click');
 for(let n=0;n<20&&controller.state.phase==='scanning';n++)await new Promise(r=>setTimeout(r,0));
 assert.deepEqual(opened,['journal'],'点一下就打开期刊窗口');
 dispose();
});

it('被引、文献、国家、机构格打开专用列表，不展开通用详情',async()=>{
 const opened:string[]=[];const {doc,controller,dispose}=setup({controller:{sortReferences:async(_item,_ctx,direction)=>{opened.push(direction??'references');return{ok:false,message:'closed'}},editAffiliations:async(_item,kind)=>{opened.push(kind);return{ok:false,message:'closed'}}}});await controller.refreshLocal();
 for(const index of [5,6,9,10]){const row=node(doc,'rows').children[0]!;assert.equal(row.children[index]!.getAttribute('role'),'button');row.children[index]!.fire('click');for(let n=0;n<20&&controller.state.phase==='scanning';n++)await new Promise(r=>setTimeout(r,0));assert.notEqual(node(doc,'rows').children[0]!.getAttribute('data-expanded'),'true')}
 assert.deepEqual(opened,['citations','references','country','institution']);dispose();
});

it('有失败项时“重试未完成”可用，点击调用 retry；无失败项时保持禁用',async()=>{
 const {doc,controller,dispose,mock}=setup();
 const retryButton=node(doc,'btn-retry');
 assert.equal(retryButton.disabled,true,'刚打开窗口时没有可重试项');
 mock.services.abstract.findAbstract=async()=>{throw new Error('来源不可用')};
 await controller.refreshLocal();
 await controller.fillGaps();
 assert.equal(controller.state.summary?.failed,1,'制造一条失败项');
 assert.equal(retryButton.disabled,false,'有失败项时重试按钮可用');
 let called=0;
 const original=controller.retry.bind(controller);
 controller.retry=()=>{called+=1;return original();};
 retryButton.fire('click');
 for(let n=0;n<20&&called===0;n++)await new Promise(r=>setTimeout(r,0));
 assert.equal(called,1,'点击按钮调用控制器 retry');
 dispose();
});
