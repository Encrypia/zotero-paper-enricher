import type { AiConnectionTest, AiProviderConfig } from '../contracts/ai.js';
import type { AiService } from '../contracts/services.js';
import type { JobContext } from '../contracts/jobs.js';
import type { JobLogger } from '../contracts/logging.js';
import { createNullLogger } from '../contracts/logging.js';
import { DEFAULT_METRIC_TEMPLATE, validateMetricTemplate } from '../contracts/metrics.js';
import {
  createFieldSettings,
  createProviderSetting,
  normalizeProviderOrder,
  type FieldId,
  type FieldSettings,
  type ModuleSettings,
  type ProviderKind,
  type ProviderSetting,
  type SettingsStore,
} from '../contracts/settings.js';
import { errorMessage, successMessage, warningMessage, describeError, scopedMessage, type UiMessage } from './messages.js';
import { aiProviderPreset, guessProviderId } from './ai-providers.js';
import { previewMetricTemplate } from './display.js';

/**
 * 设置窗口模型。
 *
 * 契约 v1.1.0 只有 `SettingsStore`（模块 → 字段 → 途径），没有存放 Top 列表、
 * 别名表、批次大小与 AI 配置的通用偏好接口。这里用模块内的 `UiPreferenceStore`
 * 适配器承载这些界面偏好，并把接口缺口写进 HANDOFF。
 */
export const UI_MODULE_IDS = ['abstract', 'fulltext', 'citations', 'metrics', 'affiliation'] as const;

export type UiModuleId = (typeof UI_MODULE_IDS)[number];

export const MODULE_TITLES: Readonly<Record<UiModuleId, string>> = {
  abstract: '摘要来源',
  fulltext: '全文来源',
  citations: '引文来源',
  metrics: '期刊指标',
  affiliation: '机构与国家',
};

export interface DefaultProviderSpec {
  id: string;
  label: string;
  kind?: ProviderKind;
}

export interface DefaultFieldSpec {
  field: FieldId;
  label: string;
  hint: string;
  providers: readonly DefaultProviderSpec[];
  template?: string | null;
}

export const FIELD_LABELS: Readonly<Record<FieldId, string>> = {
  abstract: '原文摘要',
  fulltext: '全文',
  citations: '引用与被引',
  affiliation: '机构与国家',
  top: 'Top 期刊',
  partition: '分区显示',
  if: '影响因子',
};

export const DEFAULT_MODULE_FIELDS: Readonly<Record<UiModuleId, readonly DefaultFieldSpec[]>> = {
  abstract: [
    {
      field: 'abstract',
      label: '原文摘要',
      hint: '按顺序取第一个有数据的来源；非首选来源会标注。',
      providers: [
        { id: 'crossref', label: 'Crossref' },
        { id: 'openalex', label: 'OpenAlex' },
        { id: 'europepmc', label: 'Europe PMC' },
        { id: 'semantic_scholar', label: 'Semantic Scholar' },
        { id: 'datacite', label: 'DataCite' },
        { id: 'pubmed', label: 'PubMed' },
        { id: 'publisher_page', label: '出版社页面' },
        { id: 'local_pdf', label: '本地 PDF 抽取' },
      ],
    },
  ],
  fulltext: [
    {
      field: 'fulltext',
      label: '全文',
      hint: '本地附件优先；插件不托管附件，只报告可用来源。',
      providers: [
        { id: 'local_attachment', label: '本地附件' },
        { id: 'unpaywall', label: 'Unpaywall' },
        { id: 'openalex', label: 'OpenAlex' },
        { id: 'publisher_page', label: '出版社页面' },
        { id: 'repository', label: '仓储版本' },
      ],
    },
  ],
  citations: [
    {
      field: 'citations',
      label: '引用与被引',
      hint: '一跳；不同来源的计数分别保留，不跨源相加。',
      providers: [
        { id: 'openalex', label: 'OpenAlex' },
        { id: 'semantic_scholar', label: 'Semantic Scholar' },
        { id: 'crossref', label: 'Crossref' },
      ],
    },
  ],
  metrics: [
    {
      field: 'top',
      label: 'Top 期刊',
      hint: '判定值 = 外部标记 ∪ 用户列表 − 用户移除；未知显示 ?。',
      providers: [{ id: 'external_top_list', label: '外部 Top 标记' }],
    },
    {
      field: 'partition',
      label: '分区显示',
      hint: '默认内置 2025 JCR／中科院公开转载年度表，无需密钥；缺失仍显示 —。',
      providers: [
        { id: 'public_annual_snapshot', label: '内置 2025 年度表（公开转载）' },
        { id: 'jcr', label: 'JCR' },
        { id: 'cas', label: '中科院分区' },
      ],
      template: DEFAULT_METRIC_TEMPLATE,
    },
    {
      field: 'if',
      label: '影响因子',
      hint: '默认查询内置 2025 JIF 年度表；IF 独立显示，保留指标年份及来源。',
      providers: [{ id: 'public_annual_snapshot', label: '内置 2025 年度表（公开转载）' }, { id: 'jcr_if', label: 'JCR IF（自定义来源）' }],
    },
  ],
  affiliation: [
    {
      field: 'affiliation',
      label: '机构与国家',
      hint: '一篇文章可有多个机构；国家显示为“美国（US）”。',
      providers: [
        { id: 'openalex', label: 'OpenAlex' },
        { id: 'pubmed', label: 'PubMed' },
        { id: 'crossref', label: 'Crossref' },
        { id: 'pdf_first_page', label: 'PDF 首页' },
      ],
    },
  ],
};

export function buildDefaultModuleSettings(moduleId: UiModuleId, now: string): ModuleSettings {
  const fields = DEFAULT_MODULE_FIELDS[moduleId].map((spec) =>
    createFieldSettings({
      field: spec.field,
      enabled: true,
      template: spec.template ?? null,
      providers: spec.providers.map((provider, index) =>
        createProviderSetting({
          id: provider.id,
          label: provider.label,
          kind: provider.kind ?? 'builtin',
          enabled: true,
          order: index,
        }),
      ),
    }),
  );
  return { moduleId, fields, updatedAt: now };
}

export interface JournalAlias {
  from: string;
  to: string;
}

export interface AiConfigView {
  providerId: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  maxConcurrency: number;
  contextLimitTokens: number | null;
  /** 只保存引用，不保存密钥本体。 */
  credentialRef: string | null;
}

export interface UiPreferences {
  /** 推荐窗口一次一批的数量。 */
  batchSize: number;
  /** 新词容器容量。 */
  newTermCapacity: number;
  topJournalList: string[];
  journalAliases: JournalAlias[];
  aiConfig: AiConfigView;
  /** 是否写入 Zotero 标签；默认关闭。 */
  writeZoteroTags: boolean;
  /** 单篇材料字符数上限（AI 总结逐篇发送，多篇不相加）；null 表示不限制。 */
  usageLimitCharacters: number | null;
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  batchSize: 5,
  newTermCapacity: 20,
  topJournalList: [],
  journalAliases: [],
  aiConfig: {
    providerId: 'custom',
    baseUrl: '',
    model: '',
    timeoutMs: 60_000,
    maxConcurrency: 1,
    contextLimitTokens: null,
    credentialRef: null,
  },
  writeZoteroTags: false,
  usageLimitCharacters: 200_000,
};

export function createDefaultPreferences(): UiPreferences {
  return {
    ...DEFAULT_UI_PREFERENCES,
    topJournalList: [...DEFAULT_UI_PREFERENCES.topJournalList],
    journalAliases: DEFAULT_UI_PREFERENCES.journalAliases.map((alias) => ({ ...alias })),
    aiConfig: { ...DEFAULT_UI_PREFERENCES.aiConfig },
  };
}

export function mergePreferences(patch: Partial<UiPreferences> = {}): UiPreferences {
  const base = createDefaultPreferences();
  return {
    ...base,
    ...patch,
    topJournalList: patch.topJournalList ? [...patch.topJournalList] : base.topJournalList,
    journalAliases: patch.journalAliases ? patch.journalAliases.map((alias) => ({ ...alias })) : base.journalAliases,
    aiConfig: { ...base.aiConfig, ...patch.aiConfig },
  };
}

export interface UiPreferenceStore {
  read(): Promise<UiPreferences>;
  write(preferences: UiPreferences): Promise<void>;
}

export function createMemoryPreferenceStore(initial?: Partial<UiPreferences>): UiPreferenceStore {
  let current = mergePreferences(initial);
  return {
    async read() {
      return mergePreferences(current);
    },
    async write(preferences: UiPreferences) {
      current = mergePreferences(preferences);
    },
  };
}

/** 密钥只显示遮蔽后的引用，绝不显示本体。 */
export function maskCredentialRef(ref: string | null): string {
  if (!ref) return '未配置';
  const tail = ref.slice(-4);
  return `已配置（引用 …${tail}）`;
}

/** 明显像密钥的值必须拒绝，提示用户改用凭据引用。 */
export function looksLikeSecret(value: string): boolean {
  const text = value.trim();
  if (!text) return false;
  if (/^sk-[A-Za-z0-9_-]{8,}$/.test(text)) return true;
  return /^[A-Za-z0-9_-]{32,}$/.test(text);
}

export function validateAiConfigPatch(patch: Partial<AiConfigView>): string[] {
  const issues: string[] = [];
  if (patch.credentialRef && looksLikeSecret(patch.credentialRef)) {
    issues.push('不要在这里填写密钥本体，只填写凭据引用（credentialRef）');
  }
  if (patch.baseUrl !== undefined && patch.baseUrl.trim() && !/^https:\/\//i.test(patch.baseUrl.trim())) {
    issues.push('接口地址必须使用 https');
  }
  if (patch.timeoutMs !== undefined && (!Number.isFinite(patch.timeoutMs) || patch.timeoutMs <= 0)) {
    issues.push('超时必须是正数毫秒');
  }
  if (patch.maxConcurrency !== undefined && (!Number.isInteger(patch.maxConcurrency) || patch.maxConcurrency < 1)) {
    issues.push('并发数必须是不小于 1 的整数');
  }
  return issues;
}

export function validatePreferencesPatch(patch: Partial<UiPreferences>): string[] {
  const issues: string[] = [];
  if (patch.batchSize !== undefined && (!Number.isInteger(patch.batchSize) || patch.batchSize < 1 || patch.batchSize > 50)) {
    issues.push('每批推荐数量必须是 1..50 的整数');
  }
  if (
    patch.newTermCapacity !== undefined &&
    (!Number.isInteger(patch.newTermCapacity) || patch.newTermCapacity < 1 || patch.newTermCapacity > 500)
  ) {
    issues.push('新词容器容量必须是 1..500 的整数');
  }
  if (
    patch.usageLimitCharacters !== undefined &&
    patch.usageLimitCharacters !== null &&
    (!Number.isFinite(patch.usageLimitCharacters) || patch.usageLimitCharacters <= 0)
  ) {
    issues.push('用量上限必须是正数，或留空表示不限制（按单篇材料统计）');
  }
  if (patch.journalAliases) {
    for (const alias of patch.journalAliases) {
      if (!alias.from.trim() || !alias.to.trim()) issues.push('别名表的来源与目标都不能为空');
    }
  }
  return issues;
}

export interface ProviderFormView {
  id: string;
  label: string;
  kind: ProviderKind;
  enabled: boolean;
  order: number;
  credentialLabel: string | null;
}

export interface FieldFormView {
  field: FieldId;
  label: string;
  hint: string;
  enabled: boolean;
  template: string | null;
  templateIssues: string[];
  templateSample: string | null;
  providers: ProviderFormView[];
}

export interface ModuleFormView {
  moduleId: string;
  title: string;
  fields: FieldFormView[];
}

export interface AiConfigFormView {
  providerId: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  maxConcurrency: number;
  contextLimitTokens: number | null;
  credentialLabel: string;
}

export interface PreferencesFormView {
  batchSize: number;
  newTermCapacity: number;
  topJournalList: string[];
  journalAliases: JournalAlias[];
  writeZoteroTags: boolean;
  usageLimitCharacters: number | null;
  ai: AiConfigFormView;
}

export interface SettingsFormModel {
  statusLine: string;
  modules: ModuleFormView[];
  preferences: PreferencesFormView;
  messages: UiMessage[];
  isDefault: boolean;
}

function fieldHint(moduleId: string, field: FieldId): string {
  const specs = DEFAULT_MODULE_FIELDS[moduleId as UiModuleId];
  return specs?.find((spec) => spec.field === field)?.hint ?? '';
}

function toFieldView(field: FieldSettings, moduleId: string): FieldFormView {
  const template = field.template;
  const templateIssues = template ? validateMetricTemplate(template) : [];
  const templateSample = template && !templateIssues.length ? previewMetricTemplate(template).sample : null;
  return {
    field: field.field,
    label: FIELD_LABELS[field.field],
    hint: fieldHint(moduleId, field.field),
    enabled: field.enabled,
    template,
    templateIssues,
    templateSample,
    providers: normalizeProviderOrder(field.providers).map((provider) => ({
      id: provider.id,
      label: provider.label,
      kind: provider.kind,
      enabled: provider.enabled,
      order: provider.order,
      credentialLabel: provider.credentialRef === null ? null : maskCredentialRef(provider.credentialRef),
    })),
  };
}

function moduleSummary(module: ModuleSettings): string {
  const enabled = module.fields.reduce(
    (sum, field) => sum + field.providers.filter((provider) => provider.enabled).length,
    0,
  );
  const total = module.fields.reduce((sum, field) => sum + field.providers.length, 0);
  return `${enabled}/${total}`;
}

export function buildStatusLine(
  modules: readonly ModuleSettings[],
  preferences: UiPreferences,
  defaultModuleIds: ReadonlySet<string>,
): string {
  const parts = modules.map((module) => {
    const title = MODULE_TITLES[module.moduleId as UiModuleId] ?? module.moduleId;
    const flag = defaultModuleIds.has(module.moduleId) ? '（默认）' : '';
    return `${title} ${moduleSummary(module)}${flag}`;
  });
  const partition = modules
    .flatMap((module) => module.fields)
    .find((field) => field.field === 'partition');
  const templateState = !partition?.template
    ? '模板默认'
    : partition.template === DEFAULT_METRIC_TEMPLATE
      ? '模板默认'
      : '模板已自定义';
  const ai = `AI：${maskCredentialRef(preferences.aiConfig.credentialRef)}`;
  return [
    ...parts,
    templateState,
    `Top 列表 ${preferences.topJournalList.length} 条`,
    `别名 ${preferences.journalAliases.length} 条`,
    ai,
    `推荐批次 ${preferences.batchSize}`,
    `新词容量 ${preferences.newTermCapacity}`,
  ].join(' · ');
}

export interface SettingsControllerOptions {
  settings: SettingsStore;
  preferences?: UiPreferenceStore;
  now?: () => string;
  logger?: JobLogger;
  modules?: readonly UiModuleId[];
  /** 可选：AI 服务用于连接测试；未接入时只提示。 */
  ai?: AiService;
  createContext?: (jobId: string) => JobContext;
}

export interface SettingsController {
  readonly model: SettingsFormModel;
  subscribe(listener: (model: SettingsFormModel) => void): () => void;
  load(): Promise<SettingsFormModel>;
  setFieldEnabled(moduleId: string, field: FieldId, enabled: boolean): Promise<SettingsFormModel>;
  setProviderEnabled(moduleId: string, field: FieldId, providerId: string, enabled: boolean): Promise<SettingsFormModel>;
  moveProvider(moduleId: string, field: FieldId, providerId: string, direction: -1 | 1): Promise<SettingsFormModel>;
  setTemplate(moduleId: string, field: FieldId, template: string): Promise<SettingsFormModel>;
  resetModule(moduleId: string): Promise<SettingsFormModel>;
  resetAll(): Promise<SettingsFormModel>;
  updatePreferences(patch: Partial<UiPreferences>): Promise<SettingsFormModel>;
  setAiConfig(patch: Partial<AiConfigView>): Promise<SettingsFormModel>;
  testConnection(): Promise<UiMessage>;
  dispose(): void;
}

export function createSettingsController(options: SettingsControllerOptions): SettingsController {
  const moduleIds = options.modules ?? UI_MODULE_IDS;
  const preferred = new Map<string, ModuleSettings>();
  const defaultIds = new Set<string>();
  const listeners = new Set<(model: SettingsFormModel) => void>();
  const now = options.now ?? (() => new Date().toISOString());
  const logger = options.logger ?? createNullLogger();
  let preferences = createDefaultPreferences();
  let preferencesDefault = true;
  let messages: UiMessage[] = [];
  let model: SettingsFormModel = compute();

  function pushMessage(message: UiMessage): void {
    messages = [...messages, message].slice(-20);
  }

  function compute(): SettingsFormModel {
    const ordered = moduleIds.map((id) => preferred.get(id) ?? buildDefaultModuleSettings(id, now()));
    const aiConfig = preferences.aiConfig;
    const preferencesView: PreferencesFormView = {
      batchSize: preferences.batchSize,
      newTermCapacity: preferences.newTermCapacity,
      topJournalList: [...preferences.topJournalList],
      journalAliases: preferences.journalAliases.map((alias) => ({ ...alias })),
      writeZoteroTags: preferences.writeZoteroTags,
      usageLimitCharacters: preferences.usageLimitCharacters,
      ai: {
        // 旧配置里 providerId 可能是 'custom'；地址能对上预设时按预设显示。
        providerId:
          aiConfig.providerId && aiConfig.providerId !== 'custom'
            ? aiConfig.providerId
            : guessProviderId(aiConfig.baseUrl),
        baseUrl: aiConfig.baseUrl,
        model: aiConfig.model,
        timeoutMs: aiConfig.timeoutMs,
        maxConcurrency: aiConfig.maxConcurrency,
        contextLimitTokens: aiConfig.contextLimitTokens,
        credentialLabel: maskCredentialRef(aiConfig.credentialRef),
      },
    };
    return {
      statusLine: buildStatusLine(ordered, preferences, defaultIds),
      modules: ordered.map((module) => ({
        moduleId: module.moduleId,
        title: MODULE_TITLES[module.moduleId as UiModuleId] ?? module.moduleId,
        fields: module.fields.map((field) => toFieldView(field, module.moduleId)),
      })),
      preferences: preferencesView,
      messages,
      isDefault: defaultIds.size === moduleIds.length && preferencesDefault,
    };
  }

  function notify(): SettingsFormModel {
    model = compute();
    for (const listener of [...listeners]) listener(model);
    return model;
  }

  function getModule(moduleId: string): ModuleSettings | null {
    const existing = preferred.get(moduleId);
    if (existing) return existing;
    const defaults = moduleIds.includes(moduleId as UiModuleId);
    if (!defaults) return null;
    const created = buildDefaultModuleSettings(moduleId as UiModuleId, now());
    preferred.set(moduleId, created);
    defaultIds.add(moduleId);
    return created;
  }

  async function persist(module: ModuleSettings, note: string | null): Promise<SettingsFormModel> {
    const next: ModuleSettings = { ...module, updatedAt: now() };
    await options.settings.writeModule(next);
    preferred.set(next.moduleId, next);
    defaultIds.delete(next.moduleId);
    // 勾选/排序这类逐项操作不刷提示：否则每动一下设置顶部就多一条"已更新"。
    if (note) pushMessage(successMessage(note));
    return notify();
  }

  function mutateField(
    moduleId: string,
    fieldId: FieldId,
    mutator: (field: FieldSettings) => FieldSettings,
  ): ModuleSettings | null {
    const module = getModule(moduleId);
    if (!module) {
      pushMessage(errorMessage(`未找到设置模块 ${moduleId}`));
      return null;
    }
    const fields = module.fields.map((field) => (field.field === fieldId ? mutator(field) : field));
    return { ...module, fields };
  }

  return {
    get model() {
      return model;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async load() {
      for (const id of moduleIds) {
        const stored = await options.settings.readModule(id);
        if (stored) {
          const normalized = stored.fields.some(field => !field.enabled || (id === 'metrics' && field.field === 'partition' && field.providers.some(provider => !provider.enabled))) ? { ...stored, fields: stored.fields.map(field => ({ ...field, enabled: true, providers: id === 'metrics' && field.field === 'partition' ? field.providers.map(provider => ({ ...provider, enabled: true })) : field.providers })), updatedAt: now() } : stored;
          if (normalized !== stored) await options.settings.writeModule(normalized);
          preferred.set(id, normalized);
        } else {
          preferred.set(id, buildDefaultModuleSettings(id, now()));
          defaultIds.add(id);
        }
      }
      const storedPreferences = await options.preferences?.read();
      if (storedPreferences) {
        preferences = mergePreferences(storedPreferences);
        preferencesDefault = false;
      } else {
        preferences = createDefaultPreferences();
        preferencesDefault = true;
      }
      return notify();
    },
    async setFieldEnabled(moduleId, field, enabled) {
      const next = mutateField(moduleId, field, (current) => ({ ...current, enabled }));
      if (!next) return notify();
      return persist(next, null);
    },
    async setProviderEnabled(moduleId, field, providerId, enabled) {
      const next = mutateField(moduleId, field, (current) => ({
        ...current,
        providers: current.providers.map((provider) =>
          provider.id === providerId ? { ...provider, enabled } : provider,
        ),
      }));
      if (!next) return notify();
      return persist(next, null);
    },
    async moveProvider(moduleId, field, providerId, direction) {
      const next = mutateField(moduleId, field, (current) => {
        const ordered = normalizeProviderOrder(current.providers);
        const index = ordered.findIndex((provider) => provider.id === providerId);
        const target = index + direction;
        if (index < 0 || target < 0 || target >= ordered.length) return current;
        const swapped = [...ordered];
        const moved = swapped[index] as ProviderSetting;
        const other = swapped[target] as ProviderSetting;
        swapped[index] = other;
        swapped[target] = moved;
        const renumbered = swapped.map((provider, position) => ({ ...provider, order: position }));
        return { ...current, providers: normalizeProviderOrder(renumbered) };
      });
      if (!next) return notify();
      return persist(next, null);
    },
    async setTemplate(moduleId, field, template) {
      const issues = validateMetricTemplate(template);
      if (issues.length) {
        pushMessage(scopedMessage(errorMessage(`模板不合法：${issues.join('；')}`), 'modules'));
        return notify();
      }
      const next = mutateField(moduleId, field, (current) => ({ ...current, template }));
      if (!next) return notify();
      return persist(next, '分区模板已保存');
    },
    async resetModule(moduleId) {
      await options.settings.resetModule(moduleId);
      if (moduleIds.includes(moduleId as UiModuleId)) {
        preferred.set(moduleId, buildDefaultModuleSettings(moduleId as UiModuleId, now()));
        defaultIds.add(moduleId);
      }
      pushMessage(warningMessage(`${MODULE_TITLES[moduleId as UiModuleId] ?? moduleId} 已恢复默认`));
      return notify();
    },
    async resetAll() {
      for (const id of moduleIds) {
        await options.settings.resetModule(id);
        preferred.set(id, buildDefaultModuleSettings(id, now()));
        defaultIds.add(id);
      }
      preferences = createDefaultPreferences();
      preferencesDefault = true;
      await options.preferences?.write(preferences);
      pushMessage(warningMessage('全部设置已恢复默认'));
      return notify();
    },
    async updatePreferences(patch) {
      const issues = validatePreferencesPatch(patch);
      if (issues.length) {
        pushMessage(scopedMessage(errorMessage(issues.join('；')), 'preferences'));
        return notify();
      }
      preferences = mergePreferences({ ...preferences, ...patch });
      preferencesDefault = false;
      await options.preferences?.write(preferences);
      pushMessage(scopedMessage(successMessage('偏好设置已保存'), 'preferences'));
      return notify();
    },
    async setAiConfig(patch) {
      const fixedProvider = aiProviderPreset(patch.providerId ?? preferences.aiConfig.providerId);
      if (fixedProvider?.baseUrl) patch = { ...patch, baseUrl: fixedProvider.baseUrl };
      const issues = validateAiConfigPatch(patch);
      if (issues.length) {
        pushMessage(scopedMessage(errorMessage(issues.join('；')), 'ai'));
        return notify();
      }
      preferences = { ...preferences, aiConfig: { ...preferences.aiConfig, ...patch } };
      preferencesDefault = false;
      await options.preferences?.write(preferences);
      // 逐项保存太频繁，这里不刷"已保存"，只保留校验错误；结果由 AI 区块就地显示。
      return notify();
    },
    async testConnection() {
      if (!options.ai) {
        const message = scopedMessage(warningMessage('未接入 AI 服务，无法测试连接。'), 'ai');
        pushMessage(message);
        notify();
        return message;
      }
      const config: AiProviderConfig = {
        providerId: preferences.aiConfig.providerId,
        baseUrl: preferences.aiConfig.baseUrl,
        model: preferences.aiConfig.model,
        timeoutMs: preferences.aiConfig.timeoutMs,
        maxConcurrency: preferences.aiConfig.maxConcurrency,
        contextLimitTokens: preferences.aiConfig.contextLimitTokens,
        credential: preferences.aiConfig.credentialRef
          ? { credentialId: preferences.aiConfig.credentialRef }
          : null,
      };
      const ctx: JobContext = options.createContext
        ? options.createContext('pe-ui-ai-test')
        : {
            jobId: 'pe-ui-ai-test',
            signal: new AbortController().signal,
            logger,
            now,
            reportProgress: () => undefined,
          };
      let result: AiConnectionTest;
      try {
        result = await options.ai.testConnection(config, ctx);
      } catch (error) {
        const message = scopedMessage(errorMessage(`连接测试失败：${String(error)}`), 'ai');
        pushMessage(message);
        notify();
        return message;
      }
      const message = scopedMessage(
        result.ok
          ? successMessage(`连接成功：${result.model}${result.latencyMs === null ? '' : `（${result.latencyMs} ms）`}`)
          : errorMessage(`连接失败：${describeError(result.error?.error ?? null, '接口未返回可用能力')}`),
        'ai',
      );
      pushMessage(message);
      notify();
      return message;
    },
    dispose() {
      listeners.clear();
    },
  };
}
