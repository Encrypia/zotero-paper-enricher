import type { FieldId, ModuleSettings, SettingsStore } from '../../contracts/settings.js';
import { normalizeProviderOrder, type CustomHttpSource } from '../../contracts/settings.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './prefs.js';

/**
 * `SettingsStore` 的 prefs 实现：模块 → 字段 → 途径，整体以 JSON 字符串保存。
 *
 * 键名：`settings.<moduleId>`。写入前统一归一化途径顺序，避免出现重复序号。
 */
export function createPrefsSettingsStore(prefs: PrefAccess, onChanged?: (moduleId: string) => void): SettingsStore {
  const keyOf = (moduleId: string): string => `settings.${moduleId}`;

  const normalize = (settings: ModuleSettings): ModuleSettings => ({
    moduleId: settings.moduleId,
    updatedAt: settings.updatedAt,
    fields: settings.fields.map((field) => ({
      ...field,
      providers: normalizeProviderOrder(field.providers),
    })),
  });

  return {
    async readModule(moduleId) {
      if (!moduleId.trim()) return null;
      const stored = readJsonPref<ModuleSettings | null>(prefs, keyOf(moduleId), null);
      if (!stored || typeof stored !== 'object') return null;
      return normalize(stored);
    },
    async writeModule(settings) {
      if (!settings.moduleId.trim()) throw new Error('moduleId 不能为空');
      writeJsonPref(prefs, keyOf(settings.moduleId), normalize(settings));
      onChanged?.(settings.moduleId);
    },
    async listModules() {
      const raw = prefs.get('settings.index');
      if (typeof raw === 'string' && raw.trim()) {
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) return parsed.filter((id): id is string => typeof id === 'string');
        } catch {
          // 索引损坏时退回空表：各模块读取时仍会按 key 命中。
        }
      }
      return [];
    },
    async resetModule(moduleId) {
      writeJsonPref(prefs, keyOf(moduleId), null);
      onChanged?.(moduleId);
      const index = await this.listModules();
      const next = index.filter((id) => id !== moduleId);
      writeJsonPref(prefs, 'settings.index', next);
    },
  };
}

export interface CustomSourceRegistryOptions {
  /** 允许的字段；越界字段直接忽略。 */
  fields?: readonly FieldId[];
}

/** 自定义来源从 prefs 读取：`sources.<field>` 为 `CustomHttpSource[]`。 */
export function createPrefsCustomSourceRegistry(
  prefs: PrefAccess,
  options: CustomSourceRegistryOptions = {},
) {
  const fields = new Set<FieldId>(
    options.fields ?? ['abstract', 'fulltext', 'citations', 'affiliation', 'top', 'partition', 'if'],
  );
  return {
    list(field: FieldId): CustomHttpSource[] {
      if (!fields.has(field)) return [];
      const sources = readJsonPref<CustomHttpSource[]>(prefs, `sources.${field}`, []);
      if (!Array.isArray(sources)) return [];
      return sources
        .filter((source) => source && typeof source.id === 'string' && source.enabled !== false)
        .sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
    },
    write(field: FieldId, sources: readonly CustomHttpSource[]): void {
      if (!fields.has(field)) return;
      writeJsonPref(prefs, `sources.${field}`, sources);
    },
  };
}

export interface CredentialRefLookup {
  /** 只返回引用 id，不含密钥。 */
  listCredentialRefs(): string[];
}
