import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CJK_ROUTE_THRESHOLD,
  UNSUPPORTED_ITEM_MESSAGE,
  cjkRatio,
  createChinaRouteSettings,
  isChineseLanguage,
  isSupportedItemType,
  resolveItemRoute,
  routeFromIdentity,
  routeHintText,
  routeLabel,
  routeNote,
} from '../../src/app/item-route.js';
import { cnSearchKeywords, cnSearchTargets } from '../../src/app/cn-library.js';
import { createRouteAwareCitations, createRouteAwareFulltext } from '../../src/app/route-services.js';
import { createWorkIdentity, createJournalIdentity } from '../../src/contracts/identity.js';
import type { CitationGraphPage } from '../../src/contracts/citations.js';
import type { ProviderSetting, ModuleSettings, SettingsStore } from '../../src/contracts/settings.js';
import { createProviderSetting, createFieldSettings } from '../../src/contracts/settings.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { succeeded } from '../../src/contracts/results.js';
import { fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';

function identityOf(patch: { title?: string | null; journalTitle?: string | null }) {
  return createWorkIdentity({
    item: null,
    doi: null,
    journal: createJournalIdentity({ title: patch.journalTitle ?? null }),
    title: patch.title ?? null,
    authors: [],
    year: 2026,
    matchedBy: [],
    matchConfidence: 0.5,
  });
}

test('路线判定：学位论文按条目类型、中文条目按 language 或中日韩字符比例', () => {
  assert.equal(resolveItemRoute({ itemType: 'thesis', title: 'A study of things' }), 'thesis');
  assert.equal(resolveItemRoute({ itemType: 'journalArticle', language: 'zh-CN', title: 'Deep learning' }), 'chinese-journal');
  assert.equal(resolveItemRoute({ itemType: 'journalArticle', language: '中文' }), 'chinese-journal');
  // 英文刊名优先于中文译名；只有语言和刊名均空时中文题名兜底。
  assert.equal(resolveItemRoute({ itemType: 'journalArticle', title: '基于深度学习的中文分词方法研究', journalTitle: 'Journal of NLP' }), 'international');
  assert.equal(resolveItemRoute({ itemType: 'journalArticle', title: '基于深度学习的中文分词方法研究' }), 'chinese-journal');
  assert.equal(resolveItemRoute({ itemType: 'journalArticle', title: '基于深度学习的中文分词方法研究', doi: '10.1234/translated' }), 'international');
  assert.equal(resolveItemRoute({ itemType: 'journalArticle', title: 'Deep learning', journalTitle: '计算机学报' }), 'chinese-journal');
  assert.equal(resolveItemRoute({ itemType: 'journalArticle', language: 'en-US', title: 'Deep learning', journalTitle: 'Nature' }), 'international');
  assert.equal(resolveItemRoute({ itemType: 'journalArticle', title: null, journalTitle: null }), 'international');
});

test('中日韩字符比例与中文语言判定使用阈值，不把零星中文字符当中文条目', () => {
  assert.ok(cjkRatio('计算机学报') === 1);
  assert.equal(cjkRatio(''), 0);
  assert.equal(cjkRatio('Deep learning 方法'), 2 / 14);
  assert.ok(cjkRatio('Deep learning 方法') < CJK_ROUTE_THRESHOLD);
  assert.equal(cjkRatio(null), 0);
  assert.equal(isChineseLanguage('ZH-hans'), true);
  assert.equal(isChineseLanguage('en'), false);
  assert.equal(isChineseLanguage(null), false);
});

test('身份近似判定只看题名与刊名，服务层也能区分中文条目', () => {
  assert.equal(routeFromIdentity(identityOf({ title: '中文文献题名', journalTitle: 'Nature' })), 'international');
  assert.equal(routeFromIdentity(identityOf({ title: 'English title', journalTitle: '中国科学' })), 'chinese-journal');
  assert.equal(routeFromIdentity(identityOf({ title: 'English title', journalTitle: 'Science' })), 'international');
  assert.equal(routeFromIdentity(identityOf({ title: '中文文献题名' })), 'chinese-journal');
  assert.equal(routeFromIdentity(null), 'international');
});

test('每一步的中文/学位论文说明文案，国际路线不产生额外提示', () => {
  assert.equal(routeNote('international', 'abstract'), null);
  assert.match(routeNote('chinese-journal', 'abstract') ?? '', /海外库不覆盖/);
  assert.match(routeNote('thesis', 'metrics') ?? '', /不属于期刊/);
  assert.match(routeHintText('chinese-journal') ?? '', /不查海外库/);
  assert.match(routeHintText('thesis') ?? '', /只用本地 PDF|用本地 PDF/);
  assert.equal(routeHintText('international'), null);
  assert.equal(routeLabel('chinese-journal'), '中文期刊');
  assert.equal(routeLabel('thesis'), '学位论文');
  assert.equal(routeLabel('international'), null);
});

test('条目类型白名单只放期刊论文与学位论文', () => {
  assert.equal(isSupportedItemType('journalArticle'), true);
  assert.equal(isSupportedItemType('thesis'), true);
  assert.equal(isSupportedItemType('book'), false);
  assert.equal(isSupportedItemType(null), false);
  assert.match(UNSUPPORTED_ITEM_MESSAGE, /学位论文/);
});

function provider(id: string, enabled = true): ProviderSetting {
  return createProviderSetting({ id, label: id, enabled });
}

function storeOf(saved: ModuleSettings | null): SettingsStore {
  return {
    readModule: async () => saved,
    writeModule: async () => undefined,
    listModules: async () => (saved ? [saved.moduleId] : []),
    resetModule: async () => undefined,
  };
}

test('中文通道设置：停掉海外内置来源，保留本地 PDF、翻译器与自定义来源顺序', async () => {
  const saved: ModuleSettings = {
    moduleId: 'abstract',
    updatedAt: '2026-01-01T00:00:00.000Z',
    fields: [createFieldSettings({ field: 'abstract', providers: [provider('crossref'), provider('local_pdf'), provider('custom-1')] })],
  };
  const china = createChinaRouteSettings(storeOf(saved));
  const field = (await china.readModule('abstract'))!.fields[0]!;
  const byId = new Map(field.providers.map(entry => [entry.id, entry]));
  assert.equal(byId.get('crossref')!.enabled, false);
  assert.equal(byId.get('local_pdf')!.enabled, true);
  assert.equal(byId.get('custom-1')!.enabled, true);
  assert.deepEqual([...field.providers.map(entry => entry.id)].sort(), ['crossref', 'custom-1', 'local_pdf']);
});

test('中文通道设置：没有保存过设置时按默认来源去掉海外项；用户关掉整个字段时不动', async () => {
  const defaults = () => [provider('openalex'), provider('pubmed'), provider('crossref'), provider('local_pdf')];
  const china = createChinaRouteSettings(storeOf(null), { affiliation: defaults });
  const field = (await china.readModule('affiliation'))!.fields[0]!;
  const enabled = field.providers.filter(entry => entry.enabled).map(entry => entry.id);
  assert.deepEqual(enabled, ['local_pdf']);

  const disabled: ModuleSettings = {
    moduleId: 'abstract',
    updatedAt: '2026-01-01T00:00:00.000Z',
    fields: [createFieldSettings({ field: 'abstract', enabled: false, providers: [provider('crossref')] })],
  };
  const untouched = await createChinaRouteSettings(storeOf(disabled)).readModule('abstract');
  assert.equal(untouched!.fields[0]!.enabled, false);
  assert.equal(untouched!.fields[0]!.providers[0]!.enabled, true);
});

test('中文条目的引文不请求海外来源，国际条目照旧走原服务', async () => {
  let calls = 0;
  const page: CitationGraphPage = {
    identity: identityOf({ title: 'x' }),
    direction: 'citations',
    edges: [],
    coverage: [],
    budgetReached: false,
    provenance: fixtureProvenance(),
  };
  const base = {
    fetchEdges: async (..._args: unknown[]) => { calls++; return succeeded(page, fixtureProvenance()); },
    statistics: async (..._args: unknown[]) => { calls++; return succeeded({} as never, fixtureProvenance()); },
    oneHopCandidates: async (..._args: unknown[]) => { calls++; return succeeded([], fixtureProvenance()); },
  };
  const service = createRouteAwareCitations(base);
  const ctx = createMockJobContext();
  const chinese = await service.fetchEdges(identityOf({ title: 'English title', journalTitle: '计算机学报' }), 'citations', { maxEdges: 10 } as never, ctx);
  assert.equal(chinese.status, 'not_requested');
  assert.match(chinese.note ?? '', /不收录中文期刊引文/);
  assert.equal(calls, 0);
  const international = await service.fetchEdges(identityOf({ title: 'English title' }), 'citations', { maxEdges: 10 } as never, ctx);
  assert.equal(international.status, 'success');
  assert.equal(calls, 1);
});

test('中文库检索地址按题名+刊名/学校+年份拼接，缺题名时不给入口', () => {
  const journal = cnSearchTargets({ title: '中文分词研究', journalTitle: '计算机学报', year: 2024 });
  assert.equal(journal.length, 2);
  assert.match(journal[0]!.url, /^https:\/\/kns\.cnki\.net\/kns8s\/defaultresult\/index\?kw=/);
  assert.match(journal[1]!.url, /^https:\/\/s\.wanfangdata\.com\.cn\/paper\?q=/);
  assert.match(decodeURIComponent(journal[0]!.url), /中文分词研究/);
  assert.equal(cnSearchKeywords({ title: '论文题名', university: '清华大学', year: 2023 }), '论文题名 清华大学 2023');
  assert.deepEqual(cnSearchTargets({ title: null }), []);
});

test('中文条目没有自定义全文来源时不发起探测，配了自定义来源就照常走', async () => {
  let calls = 0;
  const base = {
    findFulltext: async (..._args: unknown[]) => { calls++; return { status: 'not_found' as const, value: null, provenance: null, error: null, attempts: [], note: null }; },
    extractText: async () => { throw new Error('不应调用'); },
  };
  const ctx = createMockJobContext();
  const chinese = identityOf({ title: 'English title', journalTitle: '中国科学' });

  const withoutCustom = createRouteAwareFulltext(base, async () => false);
  const skipped = await withoutCustom.findFulltext(chinese, ctx);
  assert.equal(skipped.status, 'not_found');
  assert.match(skipped.note ?? '', /中文来源/);
  assert.equal(calls, 0);

  const withCustom = createRouteAwareFulltext(base, async () => true);
  await withCustom.findFulltext(chinese, ctx);
  await withCustom.findFulltext(identityOf({ title: 'English title', journalTitle: 'Science' }), ctx);
  assert.equal(calls, 2);
});
