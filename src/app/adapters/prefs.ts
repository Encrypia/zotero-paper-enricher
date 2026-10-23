import type { RuntimeZotero } from '../runtime.js';

/** 所有插件 prefs 都落在 `extensions.zotero.paper-enricher.*` 下。 */
export const PREF_ROOT = 'paper-enricher';

export interface PrefAccess {
  /** key 为相对名（不含 `paper-enricher.` 前缀）。 */
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

export interface PrefAccessOptions {
  /** 便于测试断言实际写入的完整 prefs 名。 */
  onWrite?: (fullKey: string, value: unknown) => void;
}

function fullKey(key: string): string {
  return `${PREF_ROOT}.${key}`;
}

/**
 * Zotero.Prefs 绑定。
 *
 * 已核对（Zotero 10.0.6 `zotero.js`）：`Zotero.Prefs` 是
 * `extensions.zotero.` 前缀分支，因此 `get('paper-enricher.x')` 读写的是
 * `extensions.zotero.paper-enricher.x`；默认值来自 XPI 根目录的 `prefs.js`。
 */
export function createZoteroPrefAccess(zotero: RuntimeZotero, options: PrefAccessOptions = {}): PrefAccess {
  const prefs = zotero.Prefs;
  if (!prefs) throw new Error('Zotero.Prefs 不可用');
  return {
    get(key) {
      const value = prefs.get(fullKey(key));
      return value === undefined ? null : value;
    },
    set(key, value) {
      prefs.set(fullKey(key), value);
      options.onWrite?.(fullKey(key), value);
    },
  };
}

/** 内存 prefs：测试与无 prefs 的宿主使用。 */
export function createMemoryPrefAccess(initial: Record<string, unknown> = {}): PrefAccess & {
  readonly values: Map<string, unknown>;
} {
  const values = new Map<string, unknown>(Object.entries(initial));
  return {
    values,
    get(key) {
      return values.has(key) ? values.get(key) : null;
    },
    set(key, value) {
      values.set(key, value);
    },
  };
}

/** 读 JSON prefs；解析失败时回退默认值，绝不抛错阻断启动。 */
export function readJsonPref<T>(prefs: PrefAccess, key: string, fallback: T): T {
  const raw = prefs.get(key);
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonPref(prefs: PrefAccess, key: string, value: unknown): void {
  prefs.set(key, JSON.stringify(value));
}

export function readStringPref(prefs: PrefAccess, key: string, fallback: string): string {
  const raw = prefs.get(key);
  return typeof raw === 'string' ? raw : fallback;
}

export function readNumberPref(prefs: PrefAccess, key: string, fallback: number): number {
  const raw = prefs.get(key);
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() && Number.isFinite(Number(raw))) return Number(raw);
  return fallback;
}

export function readBoolPref(prefs: PrefAccess, key: string, fallback: boolean): boolean {
  const raw = prefs.get(key);
  return typeof raw === 'boolean' ? raw : fallback;
}
