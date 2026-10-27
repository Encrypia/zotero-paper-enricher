import { createFieldSettings, createProviderSetting, type ModuleSettings } from '../contracts/settings.js';
import { DEFAULT_UI_PREFERENCES, mergePreferences, type UiPreferences } from '../ui/settings-state.js';
import { termKey } from '../ui/terms.js';
import { validateCloudRecord, recordSnapshotKey, mergeRecordValues, archiveKey, object } from './cloud-record-model.js';

export const SYNC_MODULES = ['abstract', 'fulltext', 'citations', 'metrics', 'affiliation'] as const;
export const TERM_GROUPS = ['topics', 'methods', 'tasks', 'objects', 'datasets', 'metrics', 'conclusions'] as const;
export type SyncSnapshot = Record<string, unknown>;
export interface SyncDocument { format: 'paper-enricher-sync'; version: 1 | 2; data: SyncSnapshot }
export const MAX_SYNC_CHARS = 64 * 1024 * 1024;
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const string = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 20000 && value.every(string);
function invalid(): never { throw new Error('同步文件格式无效，已停止同步'); }
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (plain(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
export function safeModule(value: unknown, id: string): ModuleSettings {
  if (!plain(value) || value.moduleId !== id || !Array.isArray(value.fields) || value.fields.length > 7) invalid();
  const fields = value.fields.map(field => {
    if (!plain(field) || !['abstract','fulltext','citations','affiliation','top','partition','if'].includes(String(field.field)) || typeof field.enabled !== 'boolean' || !Array.isArray(field.providers) || field.providers.length > 100 || !(field.template === null || string(field.template))) invalid();
    return createFieldSettings({ field: field.field as Parameters<typeof createFieldSettings>[0]['field'], enabled: field.enabled, template: field.template as string | null,
      providers: field.providers.map(provider => {
        if (!plain(provider) || !string(provider.id) || !string(provider.label) || typeof provider.enabled !== 'boolean' || !['builtin','custom'].includes(String(provider.kind)) || !Number.isInteger(provider.order)) invalid();
        return createProviderSetting({ id: provider.id, label: provider.label, enabled: provider.enabled, kind: provider.kind as 'builtin' | 'custom', order: provider.order as number });
      }),
    });
  });
  if (new Set(fields.map(field => field.field)).size !== fields.length) invalid();
  // Timestamps and credential references are local bookkeeping, not sync content.
  return { moduleId: id, fields, updatedAt: '' };
}
export function safeUi(key: string, value: unknown): unknown {
  if (['batchSize','newTermCapacity'].includes(key)) { if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 10000) invalid(); return value; }
  if (key === 'writeZoteroTags') { if (typeof value !== 'boolean') invalid(); return value; }
  if (key === 'usageLimitCharacters') { if (value !== null && (!Number.isInteger(value) || (value as number) < 1)) invalid(); return value; }
  if (key === 'topJournalList') { if (!strings(value)) invalid(); return value; }
  if (key === 'journalAliases') {
    if (!Array.isArray(value) || value.length > 20000) invalid();
    return value.map(alias => {
      if (!plain(alias) || !string(alias.from) || !string(alias.to)) invalid();
      return { from: alias.from, to: alias.to };
    });
  }
  if (key === 'aiConfig') {
    if (!plain(value) || !string(value.providerId) || !string(value.baseUrl) || !string(value.model)) invalid();
    if (value.baseUrl) { const url = new URL(value.baseUrl); if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('AI 接口地址含认证信息或参数，不能同步；请使用无密钥的 HTTPS 地址'); }
    for (const name of ['timeoutMs','maxConcurrency']) if (!Number.isInteger(value[name]) || (value[name] as number) < 1) invalid();
    if (value.contextLimitTokens !== null && (!Number.isInteger(value.contextLimitTokens) || (value.contextLimitTokens as number) < 1)) invalid();
    return { providerId: value.providerId, baseUrl: value.baseUrl, model: value.model, timeoutMs: value.timeoutMs, maxConcurrency: value.maxConcurrency, contextLimitTokens: value.contextLimitTokens, credentialRef: null };
  }
  return invalid();
}
export function validateSnapshot(value: unknown): SyncSnapshot {
  if (!plain(value) || Object.keys(value).length > 100000) invalid();
  const next: SyncSnapshot = Object.create(null) as SyncSnapshot;
  for (const [key, entry] of Object.entries(value)) {
    if (key.startsWith('record:')) {
      const record = validateCloudRecord(entry);
      if (key !== recordSnapshotKey(record.kind, record.key)) invalid();
      next[key] = record;
    } else if (key.startsWith('archive:')) {
      if (!object(entry) || typeof entry.key !== 'string' || entry.key.startsWith('archive:') || typeof entry.deleted !== 'boolean') invalid();
      const archived = entry.deleted ? null : validateSnapshot({ [entry.key]: entry.value })[entry.key];
      const safe = { key: entry.key, deleted: entry.deleted, value: archived };
      if (key !== archiveKey(entry.key, safe)) invalid();
      next[key] = safe;
    } else if (key.startsWith('ui:') && Object.hasOwn(DEFAULT_UI_PREFERENCES, key.slice(3))) next[key] = safeUi(key.slice(3), entry);
    else if (key.startsWith('module:') && SYNC_MODULES.some(id => id === key.slice(7))) next[key] = safeModule(entry, key.slice(7));
    else if (key.startsWith('term:')) {
      if (!plain(entry) || !string(entry.term) || !termKey(entry.term) || key !== `term:${encodeURIComponent(termKey(entry.term))}` || !Array.isArray(entry.groups) || !entry.groups.length || !entry.groups.every(group => TERM_GROUPS.includes(group as typeof TERM_GROUPS[number]))) invalid();
      next[key] = { term: entry.term, groups: [...new Set(entry.groups)].sort() };
    } else if (key.startsWith('alias:')) {
      if (!plain(entry) || !string(entry.alias) || !string(entry.canonical) || !termKey(entry.alias) || !termKey(entry.canonical) || key !== `alias:${encodeURIComponent(termKey(entry.alias))}`) invalid();
      next[key] = { alias: entry.alias, canonical: entry.canonical };
    } else if (key === 'pending') { if (!strings(entry)) invalid(); next[key] = entry; }
    else invalid();
  }
  return next;
}
export function parseSyncDocument(body: string): SyncSnapshot {
  if (body.length > MAX_SYNC_CHARS) throw new Error('同步文件超过 64 MiB 上限');
  let document: unknown;
  try { document = JSON.parse(body); } catch { return invalid(); }
  if (!plain(document) || document.format !== 'paper-enricher-sync' || ![1, 2].includes(document.version as number)) invalid();
  return validateSnapshot(document.data);
}
export function encodeSyncDocument(data: SyncSnapshot, version: 1 | 2 = 1): string {
  const text = JSON.stringify({ format: 'paper-enricher-sync', version, data: validateSnapshot(data) } satisfies SyncDocument);
  if (text.length > MAX_SYNC_CHARS) throw new Error('同步文件超过 64 MiB 上限');
  return text;
}
export function mergeExpandedSync(base: SyncSnapshot, local: SyncSnapshot, remote: SyncSnapshot): { data: SyncSnapshot; conflicts: string[] } {
  const data: SyncSnapshot = Object.create(null) as SyncSnapshot;
  const archive = (key: string, value: unknown) => {
    const entry = { key, deleted: value === undefined, value: value ?? null }, id = archiveKey(key, entry);
    if (data[id] && stable(data[id]) !== stable(entry)) throw new Error('同步冲突副本校验失败');
    data[id] = entry;
  };
  // Include existing conflict archives before generating new ones.
  for (const [key, value] of [...Object.entries(base), ...Object.entries(local), ...Object.entries(remote)]) if (key.startsWith('archive:')) {
    if (data[key] && stable(data[key]) !== stable(value)) throw new Error('同步冲突副本校验失败');
    data[key] = value;
  }
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    if (key.startsWith('archive:')) continue;
    const b = base[key], l = local[key], r = remote[key];
    let value: unknown;
    if (stable(l) === stable(r)) value = l;
    else if (stable(l) === stable(b)) value = r;
    else if (stable(r) === stable(b)) value = l;
    else {
      const time = (v: unknown) => object(v) && typeof v.updatedAt === 'string' ? v.updatedAt : '';
      // Concurrent delete/edit keeps the edit visible and archives the deletion intent.
      const preferLocal = l !== undefined && (r === undefined || time(l) > time(r) || time(l) === time(r) && stable(l) > stable(r));
      const conflict = { value: false };
      if (key.startsWith('record:') && object(l) && object(r)) {
        value = { ...(preferLocal ? l : r), payload: mergeRecordValues(object(b) ? b.payload : undefined, l.payload, r.payload, preferLocal, conflict) };
      } else { conflict.value = true; value = preferLocal ? l : r; }
      if (conflict.value) {
        archive(key, preferLocal ? r : l);
        if (key.startsWith('record:') && object(l) && object(r)) archive(key, preferLocal ? l : r);
      }
    }
    if (value !== undefined) data[key] = value;
  }
  return { data: validateSnapshot(data), conflicts: [] };
}
export function uiFromSnapshot(data: SyncSnapshot, local: UiPreferences): UiPreferences {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_UI_PREFERENCES)) if (Object.hasOwn(data, `ui:${key}`)) patch[key] = data[`ui:${key}`];
  const next = mergePreferences(patch as Partial<UiPreferences>);
  next.aiConfig.credentialRef = next.aiConfig.providerId === local.aiConfig.providerId && next.aiConfig.baseUrl === local.aiConfig.baseUrl ? local.aiConfig.credentialRef : null;
  return next;
}
export function mergeSync(base: SyncSnapshot, local: SyncSnapshot, remote: SyncSnapshot, choice?: 'local' | 'remote'): { data: SyncSnapshot; conflicts: string[] } {
  const data: SyncSnapshot = Object.create(null) as SyncSnapshot, conflicts: string[] = [];
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    const b = base[key], l = local[key], r = remote[key];
    const lc = stable(l) !== stable(b), rc = stable(r) !== stable(b);
    let value = lc ? l : r;
    if (lc && rc && stable(l) !== stable(r)) { conflicts.push(key); value = choice === 'remote' ? r : l; }
    if (value !== undefined) data[key] = value;
  }
  return { data, conflicts };
}
