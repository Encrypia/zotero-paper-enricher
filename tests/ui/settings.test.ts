import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createMockSettingsStore } from '../../src/contracts/mocks/services.js';
import type { ModuleSettings, SettingsStore } from '../../src/contracts/settings.js';
import {
  buildDefaultModuleSettings,
  createMemoryPreferenceStore,
  createSettingsController,
  maskCredentialRef,
  validateAiConfigPatch,
  validatePreferencesPatch,
} from '../../src/ui/settings-state.js';
import { latestMessage, mountSettingsWindow } from '../../src/ui/dom/settings-window.js';
import { FakeDocument } from './helpers/fake-dom.js';
import type { UiMessage } from '../../src/ui/messages.js';

it('新 Key 失焦后保存并拉取模型；立即测试会等待同一请求完成',async()=>{
 const {services}=createMockServices();
 const preferences=createMemoryPreferenceStore({aiConfig:{providerId:'opencode-go',baseUrl:'https://opencode.ai/inference/go/openai/v1',model:'',credentialRef:null,timeoutMs:60000,maxConcurrency:1,contextLimitTokens:null}});
 const controller=createSettingsController({settings:services.settings,preferences,ai:services.ai});
 const doc=new FakeDocument();doc.addElement('sections');doc.addElement('btn-reset');let saves=0,lists=0;
 const dispose=mountSettingsWindow({controller,doc:doc.asDomDocument(),saveCredential:async(_provider,secret)=>{assert.equal(secret,'fake-key');saves++;return{ok:true,credentialRef:'ref',note:null}},listModels:async()=>{lists++;return{ok:true,models:['chat-model'],note:null}}});
 await controller.load();await new Promise(r=>setTimeout(r,0));
 const nodes=doc.getElementById('sections')!;
 const key=nodes.findAll(n=>n.getAttribute('aria-label')==='API Key')[0]!;
 key.value='fake-key';key.fire('blur');
 nodes.findAll(n=>n.tag==='button'&&n.textContent==='测试连接')[0]!.fire('click');
 await new Promise(r=>setTimeout(r,10));
 assert.equal(saves,1);assert.equal(lists,1);
 assert.equal((await preferences.read()).aiConfig.model,'chat-model');
 assert.equal((await preferences.read()).aiConfig.credentialRef,'ref');dispose();
});

const now = (): string => '2026-01-02T03:04:05.000Z';

it('模型获取失败保留原因并停止测试，不发送空模型推理请求',async()=>{
 const {services}=createMockServices();let probes=0;
 services.ai.testConnection=async()=>{probes++;throw Error('不应发送')};
 const preferences=createMemoryPreferenceStore({aiConfig:{providerId:'opencode-go',baseUrl:'https://opencode.ai/inference/go/openai/v1',model:'',credentialRef:'ref',timeoutMs:60000,maxConcurrency:1,contextLimitTokens:null}});
 const controller=createSettingsController({settings:services.settings,preferences,ai:services.ai});
 const doc=new FakeDocument();doc.addElement('sections');doc.addElement('btn-reset');
 const dispose=mountSettingsWindow({controller,doc:doc.asDomDocument(),checkCredential:async()=> 'ref',listModels:async()=>({ok:false,models:[],note:'TLS 连接失败'})});
 await controller.load();await new Promise(r=>setTimeout(r,0));
 const nodes=doc.getElementById('sections')!;nodes.findAll(n=>n.tag==='button'&&n.textContent==='测试连接')[0]!.fire('click');
 await new Promise(r=>setTimeout(r,10));assert.equal(probes,0);
 assert.ok(nodes.textContent.includes('未发送连接测试：TLS 连接失败'));dispose();
});

it('设置异步载入后恢复 DeepSeek，预设地址固定且切换服务商立即保存', async () => {
  const mock = createMockServices();
  const preferences = createMemoryPreferenceStore({ aiConfig: { providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', credentialRef: null, timeoutMs: 60000, maxConcurrency: 1, contextLimitTokens: null } });
  const controller = createSettingsController({ settings: mock.services.settings, preferences });
  const doc = new FakeDocument(); doc.addElement('sections'); doc.addElement('btn-reset');
  Object.assign(doc, { createXULElement: (tag: string) => doc.createElement(tag) });
  const dispose = mountSettingsWindow({ controller, doc: doc.asDomDocument() });
  await controller.load();
  const nodes = doc.getElementById('sections')!;
  const picker = nodes.findAll(node => node.getAttribute('class') === 'provider-select')[0]!;
  const url = nodes.findAll(node => node.getAttribute('aria-label') === '接口地址')[0]!;
  assert.equal(picker.tag, 'menulist');
  assert.equal(picker.value, 'deepseek');
  assert.equal(url.disabled, true);
  picker.value = 'openai'; picker.fire('command');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal((await preferences.read()).aiConfig.providerId, 'openai');
  assert.equal(url.value, 'https://api.openai.com/v1');
  picker.value = 'custom'; picker.fire('command');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(url.disabled, false);
  dispose();
});

it('AI 反馈位于设置区块底部，移除服务商操作说明', async () => {
  const mock = createMockServices();
  const controller = createSettingsController({ settings: mock.services.settings, ai: mock.services.ai, preferences: createMemoryPreferenceStore() });
  const doc = new FakeDocument();
  doc.addElement('sections');
  doc.addElement('btn-reset', 'button');
  const dispose = mountSettingsWindow({ controller, doc: doc.asDomDocument() });
  await controller.load();
  const section = doc.getElementById('sections')!.children.at(-1)!;
  assert.equal(section.children.at(-1)!.className, 'section-feedback');
  assert.equal(section.findAll(node => node.textContent.includes('选服务商 →')).length, 0);
  await controller.testConnection();
  assert.ok(section.children.at(-1)!.children.length > 0);
  dispose();
});

function withOpenAlexDisabled(module: ModuleSettings): ModuleSettings {
  return {
    ...module,
    fields: module.fields.map((field) => ({
      ...field,
      providers: field.providers.map((provider) =>
        provider.id === 'openalex' ? { ...provider, enabled: false } : provider,
      ),
    })),
  };
}

function setup() {
  const store = createMockSettingsStore([withOpenAlexDisabled(buildDefaultModuleSettings('abstract', now()))]);
  let writes = 0;
  let resets = 0;
  const originalWrite = store.writeModule.bind(store);
  store.writeModule = async (settings: ModuleSettings) => {
    writes += 1;
    await originalWrite(settings);
  };
  const originalReset = store.resetModule.bind(store);
  store.resetModule = async (moduleId: string) => {
    resets += 1;
    await originalReset(moduleId);
  };
  const preferences = createMemoryPreferenceStore();
  const { services } = createMockServices();
  const controller = createSettingsController({
    settings: store as SettingsStore,
    preferences,
    now,
    ai: services.ai,
    createContext: (jobId) => createMockJobContext({ jobId }),
  });
  return {
    controller,
    store,
    preferences,
    counters: () => ({ writes, resets }),
  };
}

function providerEnabled(store: SettingsStore, moduleId: string, field: 'abstract', providerId: string) {
  return store.readModule(moduleId).then((module) => {
    const target = module?.fields.find((item) => item.field === field);
    return target?.providers.find((provider) => provider.id === providerId)?.enabled ?? null;
  });
}

describe('设置窗口：载入与状态行', () => {
  it('载入模块并以状态行显示当前配置', async () => {
    const { controller } = setup();
    const model = await controller.load();
    assert.equal(model.modules.length, 5);
    assert.match(model.statusLine, /摘要来源/);
    assert.match(model.statusLine, /AI：未配置/);
    assert.match(model.statusLine, /推荐批次 5/);
    assert.equal(model.isDefault, false, '已有存储的模块视为自定义配置');
    const abstract = model.modules.find((module) => module.moduleId === 'abstract');
    assert.ok(abstract);
    assert.equal(abstract.fields.length, 1);
    assert.equal(abstract.fields[0]?.providers.length, 8);
  });
});

describe('设置窗口：勾选直接写回', () => {
  it('启用来源立即写入并归一化顺序', async () => {
    const { controller, store, counters } = setup();
    await controller.load();
    assert.equal(await providerEnabled(store, 'abstract', 'abstract', 'openalex'), false);
    const model = await controller.setProviderEnabled('abstract', 'abstract', 'openalex', true);
    assert.equal(counters().writes, 1);
    assert.equal(await providerEnabled(store, 'abstract', 'abstract', 'openalex'), true);
    const stored = await store.readModule('abstract');
    const orders = stored?.fields[0]?.providers.map((provider) => provider.order) ?? [];
    assert.deepEqual(orders, orders.map((_, index) => index));
    assert.equal(model.messages.length, 0, '切换来源不再刷提示，避免设置顶部堆"已启用"');
  });

  it('调整来源顺序后保存并保持 0..n-1', async () => {
    const { controller, store } = setup();
    await controller.load();
    await controller.moveProvider('abstract', 'abstract', 'local_pdf', -1);
    const stored = await store.readModule('abstract');
    const sorted = [...(stored?.fields[0]?.providers ?? [])].sort((a, b) => a.order - b.order).map((p) => p.id);
    assert.ok(sorted.indexOf('local_pdf') < sorted.indexOf('publisher_page'));
    assert.deepEqual(
      sorted.map((_id, index) => index),
      [0, 1, 2, 3, 4, 5, 6, 7],
    );
  });

  it('字段开关写回模块设置', async () => {
    const { controller, store } = setup();
    await controller.load();
    await controller.setFieldEnabled('metrics', 'partition', false);
    const stored = await store.readModule('metrics');
    assert.equal(stored?.fields.find((field) => field.field === 'partition')?.enabled, false);
  });
});

describe('设置窗口：模板校验', () => {
  it('非法模板被拒绝，合法模板保存并给出样例', async () => {
    const { controller, store, counters } = setup();
    await controller.load();
    const before = counters().writes;
    const rejected = await controller.setTemplate('metrics', 'partition', '{jif}');
    assert.equal(counters().writes, before, '非法模板不写入');
    assert.match(rejected.messages.at(-1)?.text ?? '', /模板不合法/);
    const saved = await controller.setTemplate('metrics', 'partition', '{jcr_quartile}（{metric_year}）');
    assert.equal(counters().writes, before + 1);
    const stored = await store.readModule('metrics');
    assert.equal(stored?.fields.find((field) => field.field === 'partition')?.template, '{jcr_quartile}（{metric_year}）');
    const partition = saved.modules
      .find((module) => module.moduleId === 'metrics')
      ?.fields.find((field) => field.field === 'partition');
    assert.deepEqual(partition?.templateIssues, []);
    assert.equal(partition?.templateSample, 'Q1（2025）');
  });
});

describe('设置窗口：AI 配置与密钥遮蔽', () => {
  it('拒绝把密钥本体写进界面配置', async () => {
    const { controller } = setup();
    await controller.load();
    const model = await controller.setAiConfig({ credentialRef: 'sk-abcdefgh12345678' });
    assert.match(model.messages.at(-1)?.text ?? '', /密钥本体/);
    assert.equal(model.preferences.ai.credentialLabel, '未配置');
  });

  it('只保存凭据引用并以遮蔽形式显示', async () => {
    const { controller, preferences } = setup();
    await controller.load();
    const model = await controller.setAiConfig({
      credentialRef: 'pe-ai-main',
      model: 'example-model',
      baseUrl: 'https://example.invalid/v1',
    });
    assert.equal(model.preferences.ai.credentialLabel, maskCredentialRef('pe-ai-main'));
    assert.match(model.preferences.ai.credentialLabel, /…main/);
    assert.ok(!JSON.stringify(model).includes('pe-ai-main'), '模型里不能出现原始引用字符串');
    const stored = await preferences.read();
    assert.equal(stored.aiConfig.credentialRef, 'pe-ai-main');
    assert.equal(stored.aiConfig.model, 'example-model');
  });

  it('连接测试使用服务并给出中文结果', async () => {
    const { controller } = setup();
    await controller.load();
    const message = await controller.testConnection();
    assert.match(message.text, /连接失败|连接成功/);
  });

  it('配置校验覆盖 https、超时、并发与批次范围', () => {
    assert.deepEqual(validateAiConfigPatch({ baseUrl: 'http://example.invalid' }), ['接口地址必须使用 https']);
    assert.ok(validateAiConfigPatch({ timeoutMs: 0 }).length === 1);
    assert.ok(validateAiConfigPatch({ maxConcurrency: 0 }).length === 1);
    assert.ok(validatePreferencesPatch({ batchSize: 0 }).length === 1);
    assert.ok(validatePreferencesPatch({ usageLimitCharacters: -1 }).length === 1);
  });
});

describe('设置窗口：偏好与恢复默认', () => {
  it('偏好写回并反映到状态行', async () => {
    const { controller, preferences } = setup();
    await controller.load();
    const model = await controller.updatePreferences({
      batchSize: 8,
      topJournalList: ['Nature', 'Science'],
      journalAliases: [{ from: 'J. Test', to: 'Journal of Testing' }],
    });
    assert.match(model.statusLine, /推荐批次 8/);
    assert.match(model.statusLine, /Top 列表 2 条/);
    assert.match(model.statusLine, /别名 1 条/);
    const stored = await preferences.read();
    assert.equal(stored.batchSize, 8);
    assert.deepEqual(stored.topJournalList, ['Nature', 'Science']);
  });

  it('恢复默认会重置全部模块与偏好', async () => {
    const { controller, store, preferences, counters } = setup();
    await controller.load();
    await controller.updatePreferences({ batchSize: 9 });
    await controller.setProviderEnabled('abstract', 'abstract', 'openalex', true);
    const model = await controller.resetAll();
    assert.equal(counters().resets, 5);
    assert.deepEqual(await store.listModules(), []);
    assert.equal(model.isDefault, true);
    assert.match(model.statusLine, /默认/);
    assert.equal(model.preferences.batchSize, 5);
    const abstract = model.modules.find((module) => module.moduleId === 'abstract');
    assert.equal(abstract?.fields[0]?.providers.every((provider) => provider.enabled), true);
    const stored = await preferences.read();
    assert.equal(stored.batchSize, 5);
  });

  it('单模块恢复默认只影响该模块', async () => {
    const { controller, store, counters } = setup();
    await controller.load();
    const model = await controller.resetModule('metrics');
    assert.equal(counters().resets, 1);
    const metrics = model.modules.find((module) => module.moduleId === 'metrics');
    assert.ok(metrics);
    assert.equal(await store.readModule('abstract') !== null, true, '其他模块保持不变');
  });
});

describe('设置里的提示只保留最新一条', () => {
  const messages: UiMessage[] = [
    { tone: 'info', text: '全局旧消息' },
    { tone: 'info', text: 'AI 旧消息', scope: 'ai' },
    { tone: 'info', text: '模块旧消息', scope: 'modules' },
    { tone: 'success', text: '全局新消息' },
    { tone: 'success', text: 'AI 新消息', scope: 'ai' },
  ];

  it('按归属取最后一条', () => {
    assert.equal(latestMessage(messages, 'ai')?.text, 'AI 新消息');
    assert.equal(latestMessage(messages, 'modules')?.text, '模块旧消息');
    assert.equal(latestMessage(messages, null)?.text, '全局新消息');
  });

  it('该归属没有消息时返回 null', () => {
    assert.equal(latestMessage(messages, 'preferences'), null);
    assert.equal(latestMessage([], 'ai'), null);
    assert.equal(latestMessage([], null), null);
  });

  it('连续多次操作后仍然只有一条', () => {
    const stacked: UiMessage[] = [
      { tone: 'info', text: '第 1 条', scope: 'ai' },
      { tone: 'info', text: '第 2 条', scope: 'ai' },
      { tone: 'success', text: '第 3 条', scope: 'ai' },
    ];
    const latest = latestMessage(stacked, 'ai');
    assert.equal(latest?.text, '第 3 条');
  });
});
