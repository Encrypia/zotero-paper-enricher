import { validateCustomSourceUrl } from './http.js';
import type { MetricSystem } from './metrics.js';

/**
 * 设置契约：模块 → 字段 → 途径（开关 + 顺序 [+ 模板]）。
 *
 * 设计要点：
 * - 用户可在设置页逐项开关、拖拽排序，并可新增自定义途径；
 * - 「按顺序取第一个有数据的；落在非首选才标注来源」由本文件纯函数统一实现，
 *   各模块不得各写一套展示逻辑；
 * - 设置持久化位置由 12 决定（当前：Zotero prefs）；密钥不写 prefs，只存 credentialId。
 */
export type FieldId =
  | 'abstract'
  | 'fulltext'
  | 'citations'
  | 'affiliation'
  | 'top'
  | 'partition'
  | 'if';

export type ProviderKind = 'builtin' | 'custom';

export interface ProviderSetting {
  /** 稳定标识，例如 'crossref'、'openalex'、'custom-1'。 */
  id: string;
  label: string;
  kind: ProviderKind;
  enabled: boolean;
  /** 越小越优先；保存时归一化为 0..n-1。 */
  order: number;
  /** 需要凭据时指向安全存储中的条目；prefs 中只保存这个引用。 */
  credentialRef: string | null;
}

export interface FieldSettings {
  field: FieldId;
  enabled: boolean;
  providers: ProviderSetting[];
  /** 仅 partition 使用：显示模板。 */
  template: string | null;
}

export interface ModuleSettings {
  moduleId: string;
  fields: FieldSettings[];
  updatedAt: string;
}

export interface SettingsStore {
  readModule(moduleId: string): Promise<ModuleSettings | null>;
  writeModule(settings: ModuleSettings): Promise<void>;
  /** 列出所有已保存设置的模块 id。 */
  listModules(): Promise<string[]>;
  /** 恢复出厂默认（只影响指定模块）。 */
  resetModule(moduleId: string): Promise<void>;
}

export function createProviderSetting(patch: Partial<ProviderSetting> & { id: string; label: string }): ProviderSetting {
  return {
    id: patch.id,
    label: patch.label,
    kind: patch.kind ?? 'builtin',
    enabled: patch.enabled ?? true,
    order: patch.order ?? 0,
    credentialRef: patch.credentialRef ?? null,
  };
}

export function createFieldSettings(patch: Partial<FieldSettings> & { field: FieldId }): FieldSettings {
  return {
    field: patch.field,
    enabled: patch.enabled ?? true,
    providers: patch.providers ?? [],
    template: patch.template ?? null,
  };
}

/** 保存前归一化顺序：按 order 排序后重写为 0..n-1，避免出现重复序号。 */
export function normalizeProviderOrder(providers: readonly ProviderSetting[]): ProviderSetting[] {
  return [...providers]
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .map((provider, index) => ({ ...provider, order: index }));
}

export function enabledProviders(field: FieldSettings): ProviderSetting[] {
  return normalizeProviderOrder(field.providers.filter((provider) => provider.enabled));
}

export interface DisplayResolution {
  /** 被选中的途径 id；全部无数据时为 null。 */
  selectedId: string | null;
  /** 是否回退到了非首选途径（需要标注来源）。 */
  isFallback: boolean;
}

/**
 * 按启用顺序取第一个有数据的途径。
 * 全部无数据时 selectedId 为 null，调用方负责显示"其中没有数据"的样式。
 */
export function resolveDisplayPreference(
  orderedEnabledIds: readonly string[],
  hasValue: (id: string) => boolean,
): DisplayResolution {
  const index = orderedEnabledIds.findIndex((id) => hasValue(id));
  if (index < 0) return { selectedId: null, isFallback: false };
  return { selectedId: orderedEnabledIds[index] ?? null, isFallback: index > 0 };
}

/** 只有落到非首选途径时才标注来源。 */
export function shouldAnnotateSource(selectedId: string | null, orderedEnabledIds: readonly string[]): boolean {
  if (!selectedId) return false;
  return orderedEnabledIds[0] !== selectedId;
}

/**
 * 用户自定义 HTTP 来源。
 *
 * 约束：仅 https；地址不得内嵌凭据；凭据通过 credentialRef 指向安全存储；
 * 响应字段用零依赖路径解析（`a.b[0].c`），不执行任意代码。
 */
export interface CustomHttpSource {
  /** 指标来源支持的体系；未指定的通用接口可返回多个体系。 */
  metricSystems?: MetricSystem[];
  id: string;
  label: string;
  moduleId: string;
  field: FieldId;
  /** 支持的占位符：{doi} {pmid} {arxiv} {openalex} {title} {issn} {year} */
  urlTemplate: string;
  method: 'GET' | 'POST';
  /** 请求头：值是字面量或 $credential 占位（由调用方从安全存储取值填充）。 */
  headers: Record<string, string>;
  credentialRef: string | null;
  /** 响应取值路径，例如 `data.abstract`、`items[0].text`。 */
  responsePath: string;
  timeoutMs: number;
  enabled: boolean;
  order: number;
}

export const CUSTOM_SOURCE_PLACEHOLDERS = [
  '{doi}',
  '{pmid}',
  '{arxiv}',
  '{openalex}',
  '{title}',
  '{issn}',
  '{year}',
] as const;

/** 校验自定义来源；返回中文问题清单，空数组表示通过。 */
export function validateCustomHttpSource(source: CustomHttpSource): string[] {
  const issues: string[] = [];
  if (!source.id.trim()) issues.push('标识不能为空');
  if (!source.label.trim()) issues.push('名称不能为空');
  if (!source.urlTemplate.trim()) {
    issues.push('URL 模板不能为空');
  } else {
    const withoutPlaceholders = source.urlTemplate.replace(/\{[a-z]+\}/gi, 'x');
    issues.push(...validateCustomSourceUrl(withoutPlaceholders));
    const used = source.urlTemplate.match(/\{[a-z]+\}/gi) ?? [];
    for (const token of used) {
      if (!(CUSTOM_SOURCE_PLACEHOLDERS as readonly string[]).includes(token.toLowerCase())) {
        issues.push(`未知占位符 ${token}`);
      }
    }
    if (!used.length) issues.push('URL 模板至少要包含一个占位符');
  }
  if (!source.responsePath.trim()) issues.push('响应字段路径不能为空');
  if (!Number.isFinite(source.timeoutMs) || source.timeoutMs <= 0) issues.push('超时必须是正数毫秒');
  if (source.headers && Object.keys(source.headers).some((key) => /[^\w-]/i.test(key))) {
    issues.push('请求头名称只能包含字母、数字和连字符');
  }
  return issues;
}

/** 用身份字段填充 URL 模板；缺失的占位符替换为空串，并报告缺失项。 */
export function fillUrlTemplate(
  template: string,
  values: Partial<Record<string, string | null>>,
): { url: string; missing: string[] } {
  const missing: string[] = [];
  const url = template.replace(/\{([a-z]+)\}/gi, (_match, name: string) => {
    const value = values[name.toLowerCase()];
    if (value === null || value === undefined || value === '') {
      missing.push(name.toLowerCase());
      return '';
    }
    return encodeURIComponent(value);
  });
  return { url, missing };
}

/** 零依赖路径取值：`a.b[0].c`。取不到返回 undefined。 */
export function extractByPath(value: unknown, path: string): unknown {
  if (!path.trim()) return undefined;
  const tokens = path.match(/[^.[\]]+/g) ?? [];
  let current: unknown = value;
  for (const token of tokens) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(token);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return current;
}
