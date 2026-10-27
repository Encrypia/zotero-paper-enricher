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
import { SCAN_FIELDS, createFieldSelection } from '../../src/ui/types.js';
import { FakeDocument, type FakeElement } from './helpers/fake-dom.js';
import { metric } from './helpers.js';

const provenance = fixtureProvenance({ provider: 'crossref' });
const items: ItemRef[] = [fixtureItemRef({ itemKey: 'K1' })];

/** 写入结果的统一形状，避免每个用例重复写全字段。 */
function writeOutcome(status: WriteStatus) {
  return { status, writtenFields: [], reason: null, conflictPreview: null, undoToken: null };
}

function setup(options: {
  localFacts?: Record<string, { hasFulltext: boolean; journalTitle?: string | null }>;
} = {}) {
  const mock = createMockServices({
    identity: {
      resolve: async (ref: ItemRef, _ctx: JobContext) =>
        succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}`, doi: '10.1000/k1' }), provenance),
      resolveJournal: async () => succeeded(fixtureIdentity().journal, provenance),
    },
  });
  mock.services.storage.readAbstract = async () =>
    succeeded({ text: null, provenance: null, schemaVersion: '1.0.0' }, provenance);
  mock.services.storage.resolveIdentity = async (ref: ItemRef) =>
    succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}`, doi: '10.1000/k1' }), provenance);

  const controller = createScanController({
    services: mock.services,
    label: (item) => `文献 ${item.itemKey}`,
    now: () => '2026-01-02T03:04:05.000Z',
    localFacts: options.localFacts,
    createContext: (jobId, signal, onProgress) =>
      createMockJobContext({ jobId, signal, reportProgress: onProgress }),
  });
  controller.setScope({ mode: 'selected_items', items, collection: null });

  const doc = new FakeDocument();
  for (const id of ['config-status', 'progress', 'rows', 'btn-fill', 'btn-cancel', 'btn-reset-options']) {
    doc.addElement(id);
  }
  for (const field of SCAN_FIELDS) doc.addElement(`field-${field}`, 'input');
  doc.addElement('field-journalAbbreviation', 'input');

  const opened: string[] = [];
  const dispose = mountScanWindow({
    controller,
    doc: doc.asDomDocument(),
    win: null,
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
    assert.ok(main.children.at(-1)!.findAll(value => value.className === 'cell-message' && value.textContent.includes('未配置IF数据源')).length);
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
    assert.equal(tr.children[1]!.findAll(node => node.textContent === '补全中…').length, 1);
    assert.equal(tr.children[2]!.findAll(node => node.textContent === '补全中…').length, 0);
    release();
    await running;
    assert.equal(node(doc, 'rows').findAll(node => node.textContent === '补全中…').length, 0);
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
    table.buttonByText('粘贴')?.fire('click');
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

  it('期刊名称列显示条目里的期刊名，且排在机构与分区之间', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const main = table.children.find((row) => row.getAttribute('data-key'))!;
    const cells = main.findAll((cell) => cell.tag === 'td');
    // 文献 + 摘要/全文/被引/参考文献/Top/国家/机构/期刊名称/分区/IF
    assert.equal(cells.length, 11, '共 11 列');
    const text = (cell: FakeElement): string => cell.findAll(() => true).map((node) => node.textContent).join('');
    assert.deepEqual(
      cells.map(text).slice(7, 10),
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
  it('没有摘要的行给出「粘贴」按钮，展开后有 DOI 按钮与输入框', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    assert.equal(controller.state.rows.length, 1);

    const table = node(doc, 'rows');
    const paste = table.buttonByText('粘贴');
    assert.ok(paste, '摘要列应有「粘贴」按钮');

    paste.fire('click');
    const doiButton = table.buttonByText('打开 DOI 页面');
    assert.ok(doiButton, '展开后应有打开 DOI 页面的按钮');
    assert.equal(doiButton.disabled, false);
    assert.ok(table.firstByTag('textarea'), '展开后应有粘贴输入框');
    assert.ok(table.buttonByText('保存摘要'), '展开后应有保存按钮');
    dispose();
  });

  it('点「打开 DOI 页面」用 doi.org 链接打开浏览器', async () => {
    const { doc, controller, dispose, opened } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    table.buttonByText('粘贴')?.fire('click');
    table.buttonByText('打开 DOI 页面')?.fire('click');
    assert.deepEqual(opened, ['https://doi.org/10.1000/k1']);
    dispose();
  });

  it('粘贴后保存写库，行内摘要变成字数并收起手动入口', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const text = '手动粘贴的摘要正文，长度足够通过校验。'.repeat(3);

    table.buttonByText('粘贴')?.fire('click');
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
    assert.equal(node(doc, 'rows').buttonByText('粘贴'), null, '有摘要后不再显示手动入口');
    dispose();
  });

  it('补全过程中按下「粘贴」也能打开手动入口，且重画后不关闭', async () => {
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

    // 补全中列表会随进度重画：按下即打开，不依赖鼠标抬起时的 click。
    table.buttonByText('粘贴')!.fire('mousedown');
    assert.ok(table.firstByTag('textarea'), '补全中也能展开粘贴输入框');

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

  it('已选字段仍是默认值（防止测试与界面默认值脱节）', () => {
    assert.deepEqual(scanFields(), {
      abstract: true,
      fulltext: true,
      citations: true,
      metrics: true,
      affiliation: true,
    });
  });
});
