import type { RuntimeItem, RuntimeZotero } from '../runtime.js';

/**
 * 用 Zotero 自己的笔记承载插件数据，让插件补充的数据随 Zotero 同步走，不再占用 WebDAV 额度。
 *
 * 约定：
 * - 条目数据写进该条目的子笔记，正文只放一段编码后的 JSON（`<pre class="pe-data">`）；
 * - 库级数据（模块设置、词库、无归属的引文/指标）放独立笔记；
 * - 单条笔记超过 `NOTE_MAX_CHARS` 时自动切成多段（`… 数据 (1/3)`），读取时按段拼接再解码——
 *   Zotero 服务端对单条笔记有长度上限，超了会返回 413「Note too long for item」，同步会一直失败；
 * - 笔记第一行是固定标题，Zotero 用首行当笔记标题，便于用户识别与排查。
 */
export const NOTE_FORMAT = 'paper-enricher-note';
export const NOTE_SCHEMA = 1;
export const NOTE_TITLE = 'Paper Enricher 数据';
export const NOTE_TAG = 'paper-enricher-data';
export const LIBRARY_NOTE_TAG = 'paper-enricher-data-library';
/** 库级数据的容器条目（常规条目，标题固定）；设置与期刊信息是它的子笔记。 */
export const LIBRARY_HOST_TAG = 'paper-enricher-data-host';
export const LIBRARY_HOST_TITLE = 'Paper Enricher 数据（库）';
export const LIBRARY_SETTINGS_TAG = 'paper-enricher-data-settings';
export const LIBRARY_JOURNALS_TAG = 'paper-enricher-data-journals';
/** 每页多少条期刊信息；一页应当正好是一条笔记（约 30 条 ≈ 7,000 字符 < 单条上限）。 */
export const LIBRARY_JOURNAL_PAGE_SIZE = 30;
export const NOTE_INTRO = '由「论文摘要与全文补全」插件自动维护，请勿手动编辑。';

/**
 * 单条笔记里 base64 正文的最大字符数。
 *
 * 取值保守：Zotero 服务端会拒收过长笔记（客户端只能看到 413 / Note too long for item），
 * 而属实测本机最长的一条曾到 801 KB 导致同步失败。60 KB 的 base64 约合 45 KB 原始数据，
 * 即使再叠上 HTML 包装也远离上限。
 */
export const NOTE_MAX_CHARS = 12_000;

/** 一条记录的持久化形态；与 `StoredRecordEnvelope` 对齐，只是不带 kind（kind 由外层键给出）。 */
export interface NoteRecord { schemaVersion: string; updatedAt: string; payload: Record<string, unknown> }

export interface NoteHost { kind: 'item' | 'library'; libraryId: number; itemKey?: string }

export interface NoteData {
  format: typeof NOTE_FORMAT;
  schema: number;
  host: NoteHost;
  writtenAt: string;
  /** `{host, records}` 的稳定哈希；写入前用它判断内容是否真的变了。 */
  hash: string;
  /** 条目作用域记录是单值；共享记录（引文/指标）是「键 → 记录」。 */
  records: Record<string, NoteRecord | Record<string, NoteRecord>>;
  /** 仅库级笔记使用：模块设置/界面偏好/词库的快照。 */
  settings?: Record<string, unknown>;
}

export type NoteEncoding = 'base64' | 'base64+deflate' | 'base64+gzip';

export interface NoteBody { encoding: NoteEncoding; text: string }

const SHARED_KEYS = new Set(['citations', 'metrics']);

export function isSharedRecord(kind: string): boolean {
  return SHARED_KEYS.has(kind);
}

/** 稳定序列化：对象键排序，便于哈希判等。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(entry => canonicalJson(entry)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
  return `{${entries.join(',')}}`;
}

/** 变更检测用的轻量哈希（非加密），只要求同内容同值。 */
export function textHash(text: string): string {
  let a = 2166136261, b = 3335557771;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b ^ code, 2246822519);
  }
  return `${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${text.length.toString(16)}`;
}

/** 只覆盖 host + records：`writtenAt` 变化不应触发重写。 */
export function noteHash(host: NoteHost, records: NoteData['records']): string {
  return textHash(canonicalJson({ host, records }));
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const left = bytes[index]!;
    const middle = bytes[index + 1];
    const right = bytes[index + 2];
    out += BASE64[left >> 2];
    out += BASE64[((left & 3) << 4) | ((middle ?? 0) >> 4)];
    out += middle === undefined ? '=' : BASE64[((middle & 15) << 2) | ((right ?? 0) >> 6)];
    out += right === undefined ? '=' : BASE64[right & 63];
  }
  return out;
}

export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, '');
  if (clean.length % 4 !== 0) throw new Error('笔记里的数据不是有效的 base64');
  const bytes: number[] = [];
  for (let index = 0; index < clean.length; index += 4) {
    const char = (position: number): number => {
      const value = clean[index + position];
      return value === undefined || value === '=' ? 0 : BASE64.indexOf(value);
    };
    const a = char(0), b = char(1), c = char(2), d = char(3);
    if (a < 0 || b < 0 || c < 0 || d < 0) throw new Error('笔记里的数据不是有效的 base64');
    bytes.push((a << 2) | (b >> 4));
    if (clean[index + 2] !== '=' && clean[index + 2] !== undefined) bytes.push(((b & 15) << 4) | (c >> 2));
    if (clean[index + 3] !== '=' && clean[index + 3] !== undefined) bytes.push(((c & 3) << 6) | d);
  }
  return Uint8Array.from(bytes);
}

type CompressionCtor = new (format: string) => { readable: unknown; writable: unknown };

function compressionCtor(name: 'CompressionStream' | 'DecompressionStream'): CompressionCtor | null {
  const scope = globalThis as unknown as Record<string, unknown>;
  const ctor = scope[name];
  return typeof ctor === 'function' ? (ctor as CompressionCtor) : null;
}

async function transform(stream: { readable: unknown; writable: unknown }, bytes: Uint8Array): Promise<Uint8Array> {
  const ResponseCtor = (globalThis as unknown as { Response?: new (body: unknown) => { arrayBuffer(): Promise<ArrayBuffer> } }).Response;
  if (!ResponseCtor) throw new Error('当前环境缺少 Response，无法压缩笔记数据');
  // 先开始消费 readable 再写入：大块数据下压缩流有背压，若等 close 之后才读，write 会永远不返回。
  const reading = new ResponseCtor(stream.readable).arrayBuffer();
  const writer = (stream.writable as { getWriter(): { write(chunk: Uint8Array): Promise<void>; close(): Promise<void> } }).getWriter();
  await writer.write(bytes);
  await writer.close();
  return new Uint8Array(await reading);
}

/** 是否支持 deflate；不支持时降级成纯 base64（体积更大但仍可用）。 */
export function supportsDeflate(): boolean {
  return Boolean(compressionCtor('CompressionStream') && compressionCtor('DecompressionStream'));
}

export async function encodeNoteBody(payload: Record<string, unknown>, deflate = supportsDeflate()): Promise<NoteBody> {
  const json = canonicalJson(payload);
  if (!deflate) return { encoding: 'base64', text: bytesToBase64(new TextEncoder().encode(json)) };
  const Compressor = compressionCtor('CompressionStream')!;
  return { encoding: 'base64+deflate', text: bytesToBase64(await transform(new Compressor('deflate-raw'), new TextEncoder().encode(json))) };
}

/** Zotero 自带的 gzip（`Zotero.Utilities.Internal`）：真机上没有 CompressionStream，这是可用的压缩通道。 */
export interface GzipApi { gzip(data: string): Promise<string>; gunzip(data: string): Promise<string> }

function binaryToBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index) & 0xff;
  return bytes;
}

function bytesToBinary(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 1) out += String.fromCharCode(bytes[index]!);
  return out;
}

/** 压缩优先级：Zotero gzip（真机）> deflate-stream（测试/新引擎）> 不压缩。 */
export async function encodePayload(payload: Record<string, unknown>, gzipApi: GzipApi | null): Promise<NoteBody> {
  const json = canonicalJson(payload);
  if (gzipApi) {
    const packed = await gzipApi.gzip(json);
    return { encoding: 'base64+gzip', text: bytesToBase64(binaryToBytes(packed)) };
  }
  return encodeNoteBody(payload);
}

export async function decodePayload(encoding: NoteEncoding, text: string, gzipApi: GzipApi | null): Promise<Record<string, unknown>> {
  if (encoding !== 'base64+gzip') return decodeNoteBody(encoding, text);
  if (!gzipApi) throw new Error('当前环境不支持解压笔记数据（缺少 Zotero.Utilities.Internal）');
  const json = await gzipApi.gunzip(bytesToBinary(base64ToBytes(text)));
  const parsed: unknown = JSON.parse(json);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('笔记里的数据不是对象');
  return parsed as Record<string, unknown>;
}

export async function decodeNoteBody(encoding: NoteEncoding, text: string): Promise<Record<string, unknown>> {
  const raw = base64ToBytes(text);
  let json: string;
  if (encoding === 'base64') json = new TextDecoder().decode(raw);
  else {
    const Decompressor = compressionCtor('DecompressionStream');
    if (!Decompressor) throw new Error('当前环境不支持解压笔记数据');
    json = new TextDecoder().decode(await transform(new Decompressor('deflate-raw'), raw));
  }
  const parsed: unknown = JSON.parse(json);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('笔记里的数据不是对象');
  return parsed as Record<string, unknown>;
}

export interface ParsedNoteBody {
  format: string;
  schema: number;
  encoding: NoteEncoding;
  hash: string;
  text: string;
  /** 分段序号（从 1 开始）；单段笔记为 1。 */
  part: number;
  /** 总段数；单段笔记为 1。 */
  total: number;
}

export function buildNoteHtml(body: NoteBody, hash: string, part = 1, total = 1, title = NOTE_TITLE): string {
  const escape = (value: string): string => value
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const heading = total > 1 ? `${title} (${part}/${total})` : title;
  const partAttributes = total > 1 ? ` data-part="${part}" data-total="${total}"` : '';
  return [
    `<h1>${heading}</h1>`,
    `<p>${NOTE_INTRO}</p>`,
    `<pre class="pe-data" data-format="${NOTE_FORMAT}" data-schema="${NOTE_SCHEMA}" data-encoding="${body.encoding}" data-hash="${escape(hash)}"${partAttributes}>${escape(body.text)}</pre>`,
  ].join('\n');
}

export function parseNoteHtml(html: string): ParsedNoteBody | null {
  const match = /<pre[^>]*class="pe-data"[^>]*>([\s\S]*?)<\/pre>/i.exec(html);
  if (!match) return null;
  const opening = match[0].slice(0, match[0].indexOf('>') + 1);
  const attribute = (name: string): string | null => {
    const found = new RegExp(`${name}="([^"]*)"`, 'i').exec(opening);
    return found ? found[1]! : null;
  };
  const format = attribute('data-format');
  const schema = Number(attribute('data-schema'));
  const encoding = attribute('data-encoding');
  if (format !== NOTE_FORMAT || !Number.isInteger(schema)) return null;
  if (encoding !== 'base64' && encoding !== 'base64+deflate' && encoding !== 'base64+gzip') return null;
  const unescape = (value: string): string => value
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const part = Number(attribute('data-part') ?? '1');
  const total = Number(attribute('data-total') ?? '1');
  return {
    format, schema, encoding,
    hash: unescape(attribute('data-hash') ?? ''),
    text: unescape(match[1]!.trim()),
    part: Number.isInteger(part) && part > 0 ? part : 1,
    total: Number.isInteger(total) && total > 0 ? total : 1,
  };
}

/** 把本地记录组装成笔记数据；条目作用域用单值，共享记录用「键 → 记录」。 */
export function buildNoteData(options: {
  host: NoteHost;
  records: ReadonlyArray<{ kind: string; key: string; schemaVersion: string; updatedAt: string; payload: unknown }>;
  writtenAt: string;
}): NoteData {
  const records: NoteData['records'] = {};
  for (const record of options.records) {
    const entry: NoteRecord = { schemaVersion: record.schemaVersion, updatedAt: record.updatedAt, payload: record.payload as Record<string, unknown> };
    if (!isSharedRecord(record.kind)) { records[record.kind] = entry; continue; }
    const bucket = (records[record.kind] as Record<string, NoteRecord> | undefined) ?? {};
    bucket[record.key] = entry;
    records[record.kind] = bucket;
  }
  return {
    format: NOTE_FORMAT, schema: NOTE_SCHEMA, host: options.host,
    writtenAt: options.writtenAt, hash: noteHash(options.host, records), records,
  };
}

/** 展开成 (kind, key, 记录) 列表，供还原时按 updatedAt 合并。 */
export function flattenNoteData(data: NoteData): Array<{ kind: string; key: string; record: NoteRecord }> {
  const out: Array<{ kind: string; key: string; record: NoteRecord }> = [];
  for (const [kind, value] of Object.entries(data.records)) {
    if (isSharedRecord(kind)) {
      for (const [key, record] of Object.entries(value as Record<string, NoteRecord>)) out.push({ kind, key, record });
      continue;
    }
    if (!data.host.itemKey) continue;
    out.push({ kind, key: `${data.host.libraryId}/${data.host.itemKey}`, record: value as NoteRecord });
  }
  return out;
}

/** 从 Zotero 全局取自带的 gzip/gunzip（`Zotero.Utilities.Internal`）；没有就返回 null。 */
function runtimeGzip(zotero: RuntimeZotero): GzipApi | null {
  const internal = (zotero as unknown as {
    Utilities?: { Internal?: { gzip?: unknown; gunzip?: unknown } };
  }).Utilities?.Internal;
  if (internal && typeof internal.gzip === 'function' && typeof internal.gunzip === 'function') {
    return internal as unknown as GzipApi;
  }
  return null;
}

export interface NoteRuntimeItem extends RuntimeItem {
  setNote?(html: string): void;
  getNote?(): string;
  getNotes?(): number[];
  /** ?????????? Zotero ????? `version` ???????????? */
  dateModified?: string;
  version?: number;
}

export interface NoteWriteResult { written: boolean; noteId: number | null; reason: string }

/** 条目笔记的宿主 key 被校正过一次的结果（条目合并后补正）。 */
export interface NoteHostRepair {
  /** 校正后的笔记数据（host 已指向实际父条目）。 */
  data: NoteData;
  noteId: number | null;
  /** 笔记里原来记的条目 key（可能已是主条目 key）。 */
  oldItemKey: string;
  /** 笔记实际挂着的条目 key（合并后的主条目）。 */
  newItemKey: string;
  /** 是否真的重写了笔记（host 不一致才写）。 */
  rewritten: boolean;
}

export interface NoteMirror {
  /** 读该条目已有的镜像笔记；没有或格式不符时返回 null。 */
  read(item: RuntimeItem): Promise<{ data: NoteData; note: NoteRuntimeItem } | null>;
  /** 写入或更新；内容未变时返回 written=false。 */
  write(item: RuntimeItem, data: NoteData, options?: { writtenAt?: string }): Promise<NoteWriteResult>;
  /** 扫描整库的镜像笔记（含库级笔记）。 */
  scan(libraryId: number): Promise<NoteData[]>;
  /** 只解码变化过的笔记；返回本次看到的版本戳，供下次增量。 */
  scanWithStamps(libraryId: number, stamps?: Map<number, string>): Promise<{ notes: NoteData[]; stamps: Map<number, string> }>;
  /** 读取库级笔记（独立笔记，不挂在任何条目下）。 */
  readLibrary(libraryId: number): Promise<{ data: NoteData; note: NoteRuntimeItem } | null>;
  /** 写入库级笔记；没有就建一条独立笔记。 */
  writeLibrary(libraryId: number, data: NoteData, options?: { writtenAt?: string; settings?: Record<string, unknown>; title?: string; tag?: string }): Promise<NoteWriteResult>;
  /** 删除该条目的镜像笔记（清理入口用）。 */
  remove(item: RuntimeItem): Promise<number>;
  /**
   * 列出“合并后的主条目”下挂的插件数据笔记（host 已对齐到主条目），供调用方把记录补回主条目。
   *
   * 条目被合并后，Zotero 会把笔记移到主条目下，但只改写 HTML 里的条目链接；笔记 base64 里的
   * `host.itemKey` 可能仍是旧条目的 key。host 不一致时这里会重写笔记（`rewritten: true`）；
   * 一致时只返回数据。只处理带 `dc:replaces` 关系的主条目，避免每次启动解压全库笔记。
   */
  repairItemHosts(libraryId: number): Promise<NoteHostRepair[]>;
}

export function createNoteMirror(zotero: RuntimeZotero, options: { maxChars?: number; gzip?: GzipApi | null } = {}): NoteMirror {
  const items = zotero.Items;
  const maxChars = options.maxChars ?? NOTE_MAX_CHARS;
  const gzipApi = options.gzip ?? runtimeGzip(zotero);

  /** 解析单条笔记的原始段（不解码），按需再拼接。 */
  const rawOf = (note: NoteRuntimeItem): ParsedNoteBody | null => {
    const parsed = parseNoteHtml(note.getNote?.() ?? '');
    if (!parsed || parsed.schema !== NOTE_SCHEMA) return null;
    return parsed;
  };

  /** 把若干段拼成一份 NoteData；段不齐或编码不一致就返回 null。 */
  const assemble = async (parts: Array<{ raw: ParsedNoteBody; note: NoteRuntimeItem }>): Promise<{ data: NoteData; note: NoteRuntimeItem } | null> => {
    if (!parts.length) return null;
    const total = parts[0]!.raw.total;
    if (total !== parts.length) return null;
    const sorted = [...parts].sort((left, right) => left.raw.part - right.raw.part);
    if (sorted.some((entry, index) => entry.raw.part !== index + 1)) return null;
    const encoding = sorted[0]!.raw.encoding;
    if (sorted.some(entry => entry.raw.encoding !== encoding)) return null;
    const text = sorted.map(entry => entry.raw.text).join('');
    try {
      const payload = await decodePayload(encoding, text, gzipApi);
      const host = payload.host as NoteHost | undefined;
      const records = (payload.records ?? {}) as NoteData['records'];
      if (!host || typeof host.libraryId !== 'number') return null;
      const settings = payload.settings && typeof payload.settings === 'object' && !Array.isArray(payload.settings)
        ? payload.settings as Record<string, unknown>
        : undefined;
      const data: NoteData = {
        format: NOTE_FORMAT, schema: NOTE_SCHEMA, host,
        writtenAt: typeof payload.writtenAt === 'string' ? payload.writtenAt : '',
        hash: noteHash(host, records), records, ...(settings ? { settings } : {}),
      };
      return { data, note: sorted[0]!.note };
    } catch {
      return null;
    }
  };

  const notesOf = (item: RuntimeItem): NoteRuntimeItem[] => {
    const ids = (item as NoteRuntimeItem).getNotes?.() ?? [];
    const list: NoteRuntimeItem[] = [];
    for (const id of ids) {
      const found = items?.get(id);
      if (found) list.push(found as NoteRuntimeItem);
    }
    return list;
  };

  const notesInLibrary = async (libraryId: number, tag: string): Promise<NoteRuntimeItem[]> => {
    const ids = (await items?.getAll?.(libraryId, false, false, true)) ?? [];
    const out: NoteRuntimeItem[] = [];
    for (const id of ids) {
      const found = items?.get(id);
      if (!found) continue;
      if (!found.getTags().some(entry => entry.tag === tag)) continue;
      out.push(found as NoteRuntimeItem);
    }
    return out;
  };

  /** 库级数据的容器条目：一个固定标题的常规条目，设置与期刊信息作为它的子笔记。 */
  const ensureHost = async (libraryId: number): Promise<NoteRuntimeItem | null> => {
    const found = (await notesInLibrary(libraryId, LIBRARY_HOST_TAG))[0];
    if (found) return found;
    const Ctor = zotero.Item;
    if (!Ctor) return null;
    const host = new Ctor('document') as NoteRuntimeItem;
    host.libraryID = libraryId;
    host.setField('title', LIBRARY_HOST_TITLE);
    host.addTag(LIBRARY_HOST_TAG);
    await host.saveTx();
    return host;
  };

  /** 期刊信息分页用的标签：第 1 页沿用旧标签，后续页加序号后缀。 */
  const journalPageTag = (index: number): string => index <= 1 ? LIBRARY_JOURNALS_TAG : `${LIBRARY_JOURNALS_TAG}-${index}`;
  const journalPageIndex = (tag: string): number => {
    if (tag === LIBRARY_JOURNALS_TAG) return 1;
    const suffix = Number(tag.slice(LIBRARY_JOURNALS_TAG.length + 1));
    return Number.isFinite(suffix) && suffix > 1 ? suffix : 0;
  };
  const isJournalPageTag = (tag: string): boolean => tag === LIBRARY_JOURNALS_TAG || (tag.startsWith(`${LIBRARY_JOURNALS_TAG}-`) && journalPageIndex(tag) > 0);
  /** 分开每页：同一页可能有多段，不同页的段号互不相干，必须按标签分组再拼。 */
  const journalPages = (notes: NoteRuntimeItem[]): Map<number, NoteRuntimeItem[]> => {
    const pages = new Map<number, NoteRuntimeItem[]>();
    for (const note of notes) {
      const index = note.getTags().map(entry => journalPageIndex(entry.tag)).filter(value => value > 0).sort((left, right) => left - right)[0];
      if (!index) continue;
      pages.set(index, [...(pages.get(index) ?? []), note]);
    }
    return pages;
  };

  /** 库级数据的两组笔记；兼容旧版本留下的独立库级笔记。 */
  const libraryGroups = async (libraryId: number): Promise<{ settings: NoteRuntimeItem[]; journals: NoteRuntimeItem[] }> => {
    const host = (await notesInLibrary(libraryId, LIBRARY_HOST_TAG))[0] ?? null;
    if (host) {
      const children = notesOf(host);
      return {
        settings: children.filter(note => note.getTags().some(entry => entry.tag === LIBRARY_SETTINGS_TAG)),
        journals: children.filter(note => note.getTags().some(entry => isJournalPageTag(entry.tag))),
      };
    }
    // 旧布局：一条独立笔记同时装 records 与 settings。
    const legacy = await notesInLibrary(libraryId, LIBRARY_NOTE_TAG);
    return { settings: legacy, journals: legacy };
  };

  /** 库级记录摊平成「一条期刊 / 一份设置」的列表，供分页使用。 */
  const libraryEntries = (records: NoteData['records']): Array<{ kind: string; key: string; record: NoteRecord }> => {
    const out: Array<{ kind: string; key: string; record: NoteRecord }> = [];
    for (const [kind, value] of Object.entries(records)) {
      if (isSharedRecord(kind)) {
        for (const [key, record] of Object.entries(value as Record<string, NoteRecord>)) out.push({ kind, key, record });
        continue;
      }
      out.push({ kind, key: '', record: value as NoteRecord });
    }
    return out.sort((left, right) => left.kind === right.kind ? left.key.localeCompare(right.key) : left.kind.localeCompare(right.kind));
  };
  const recordsOfEntries = (entries: Array<{ kind: string; key: string; record: NoteRecord }>): NoteData['records'] => {
    const out: NoteData['records'] = {};
    for (const entry of entries) {
      if (!isSharedRecord(entry.kind)) { out[entry.kind] = entry.record; continue; }
      out[entry.kind] = { ...((out[entry.kind] as Record<string, NoteRecord> | undefined) ?? {}), [entry.key]: entry.record };
    }
    return out;
  };
  /** 多页记录合并：共享记录按 key 叠加，其它按 kind 覆盖。 */
  const mergeRecords = (target: NoteData['records'], source: NoteData['records']): NoteData['records'] => {
    for (const [kind, value] of Object.entries(source)) {
      if (!isSharedRecord(kind)) { target[kind] = value; continue; }
      target[kind] = { ...((target[kind] as Record<string, NoteRecord> | undefined) ?? {}), ...(value as Record<string, NoteRecord>) };
    }
    return target;
  };

  const readFrom = async (notes: NoteRuntimeItem[]): Promise<{ data: NoteData; note: NoteRuntimeItem } | null> => {
    const parsed = notes
      .map(note => ({ note, raw: rawOf(note) }))
      .filter((entry): entry is { note: NoteRuntimeItem; raw: ParsedNoteBody } => Boolean(entry.raw));
    if (!parsed.length) return null;
    // 同一宿主可能既有多段残留也有单段；优先取段数最多、序号最完整的一组。
    const grouped = new Map<number, Array<{ note: NoteRuntimeItem; raw: ParsedNoteBody }>>();
    for (const entry of parsed) grouped.set(entry.raw.total, [...(grouped.get(entry.raw.total) ?? []), entry]);
    for (const total of [...grouped.keys()].sort((left, right) => right - left)) {
      const assembled = await assemble(grouped.get(total)!);
      if (assembled) return assembled;
    }
    return null;
  };

  /**
   * 笔记实际挂在条目 A 下、但 host 里记着旧条目 key（条目被合并过）时，按父条目纠正。
   * 只改内存里的数据，落盘由 `write` 或 `repairItemHosts` 负责。
   */
  const alignHostToParent = async (data: NoteData, notes: NoteRuntimeItem[]): Promise<NoteData> => {
    if (data.host.kind !== 'item' || !data.host.itemKey) return data;
    const parentID = (notes[0] as { parentItemID?: number | null } | undefined)?.parentItemID ?? null;
    if (!parentID) return data;
    const parent = items?.get(parentID) as (NoteRuntimeItem & { key?: string }) | false | undefined;
    if (!parent || !parent.key || parent.key === data.host.itemKey) return data;
    const host: NoteHost = { ...data.host, itemKey: parent.key };
    return { ...data, host, hash: noteHash(host, data.records) };
  };

  /**
   * 写入一份数据：超过 `NOTE_MAX_CHARS` 就切成多段笔记，读完再拼。
   *
   * 超长笔记会被 Zotero 服务端拒收（413），同步会一直卡在那一条上，所以必须切段。
   */
  const writeInto = async (options: {
    notes: NoteRuntimeItem[];
    data: NoteData;
    writtenAt: string;
    settings?: Record<string, unknown>;
    create: () => NoteRuntimeItem;
    tag: string;
    title?: string;
    createdReason: string;
  }): Promise<NoteWriteResult> => {
    const { data, settings } = options;
    const hash = textHash(canonicalJson({
      host: data.host, records: data.records, settings: settings ?? null,
      // 默认标题不入哈希：老笔记的哈希保持不变，避免升级后整库重写。
      ...(options.title && options.title !== NOTE_TITLE ? { title: options.title } : {}),
    }));
    const existing = options.notes
      .map(note => ({ note, raw: rawOf(note) }))
      .filter((entry): entry is { note: NoteRuntimeItem; raw: ParsedNoteBody } => Boolean(entry.raw))
      .sort((left, right) => left.raw.part - right.raw.part);
    /**
     * 内容哈希没变就直接返回：**编码之前**判断，省掉 base64 + gzip。
     *
     * 哈希覆盖内容本身，所以哈希相同必然段数相同；因此只要现有各段都带同一个哈希
     * 且序号连续、总数一致，就可以确认这条笔记不需要重写。
     */
    const complete = existing.length > 0
      && existing[0]!.raw.total === existing.length
      && existing.every((entry, index) => entry.raw.part === index + 1 && entry.raw.hash === hash);
    if (complete) return { written: false, noteId: existing[0]!.note.id, reason: '内容未变化' };

    const body = await encodePayload({
      format: NOTE_FORMAT, schema: NOTE_SCHEMA, host: data.host, writtenAt: options.writtenAt, records: data.records,
      ...(settings ? { settings } : {}),
    }, gzipApi);
    const chunks = splitText(body.text, maxChars);
    const total = chunks.length;

    // 复用已有笔记（按序号），多余的删掉，缺的新建。
    const ordered = [...existing].sort((left, right) => left.raw.part - right.raw.part);
    let firstId: number | null = null;
    for (let index = 0; index < chunks.length; index += 1) {
      const html = buildNoteHtml({ encoding: body.encoding, text: chunks[index]! }, hash, index + 1, total, options.title);
      const target = ordered[index]?.note;
      if (target) {
        target.setNote?.(html);
        await target.saveTx({ skipAll: true });
        firstId ??= target.id;
        continue;
      }
      const fresh = options.create();
      fresh.setNote?.(html);
      fresh.addTag(options.tag);
      await fresh.saveTx();
      firstId ??= fresh.id;
    }
    for (const extra of ordered.slice(chunks.length)) {
      await items?.trashTx?.(extra.note.id);
    }
    return { written: true, noteId: firstId, reason: total > 1 ? `${options.createdReason}（${total} 段）` : options.createdReason };
  };

  /**
   * 把“笔记挂在条目 A 下、host 却记着条目 B（已被合并掉）”的笔记补正为 A。
   *
   * 只在真正不一致时才重写笔记；已经一致的库每次扫描都很快。
   */
  /** 条目是否“替换过别的条目”（即 Zotero 合并后留下的主条目）。 */
  const isMergeMaster = (item: unknown): boolean => {
    try {
      const relations = (item as { getRelations?(): Record<string, unknown> }).getRelations?.();
      if (!relations || typeof relations !== "object") return false;
      return Object.keys(relations).some(predicate => predicate === "dc:replaces" || predicate.endsWith("replaces"));
    } catch {
      return false;
    }
  };

  /**
   * 只处理合并后的主条目：Zotero 合并会把笔记挪到主条目下，笔记里的宿主 key 可能还是旧条目。
   * 返回这些笔记的数据（host 已对齐到主条目），供调用方把记录补回合并后的条目。
   *
   * 先按笔记的父条目筛，只有“替换过别的条目”的主条目才继续解码，避免每次启动把全库
   * 上千条笔记都解压一遍。
   */
  const repairItemHosts = async (libraryId: number): Promise<NoteHostRepair[]> => {
    const repairs: NoteHostRepair[] = [];
    const notes = await notesInLibrary(libraryId, NOTE_TAG);
    const byParent = new Map<number, NoteRuntimeItem[]>();
    for (const note of notes) {
      const parentID = (note as { parentItemID?: number | null }).parentItemID ?? null;
      if (!parentID) continue;
      byParent.set(parentID, [...(byParent.get(parentID) ?? []), note]);
    }
    const Ctor = zotero.Item;
    for (const [parentID, group] of byParent) {
      const parent = items?.get(parentID) as (NoteRuntimeItem & { key?: string }) | false | undefined;
      if (!parent || typeof parent !== "object" || !parent.key) continue;
      if (!isMergeMaster(parent)) continue;
      const assembled = await readFrom(group);
      if (!assembled) continue;
      const { data } = assembled;
      if (data.host.kind !== "item" || !data.host.itemKey) continue;
      const mismatch = data.host.itemKey !== parent.key;
      if (!mismatch) {
        repairs.push({
          data,
          noteId: null,
          oldItemKey: data.host.itemKey,
          newItemKey: parent.key,
          rewritten: false,
        });
        continue;
      }
      const host: NoteHost = { ...data.host, itemKey: parent.key };
      const fixed: NoteData = { ...data, host, hash: noteHash(host, data.records) };
      const written = await writeInto({
        notes: group,
        data: fixed,
        writtenAt: data.writtenAt || new Date().toISOString(),
        create: () => {
          if (!Ctor) throw new Error("Zotero.Item 构造器不可用，无法写入笔记");
          const note = new Ctor("note") as unknown as NoteRuntimeItem;
          note.parentItemID = parentID;
          note.libraryID = libraryId;
          return note;
        },
        tag: NOTE_TAG,
        createdReason: "已校正条目归属",
      });
      repairs.push({
        data: fixed,
        noteId: written.noteId ?? null,
        oldItemKey: data.host.itemKey,
        newItemKey: parent.key,
        rewritten: true,
      });
    }
    return repairs;
  };

  return {
    read: async (item) => readFrom(notesOf(item)),

    async write(item, data, writeOptions = {}) {
      const Ctor = zotero.Item;
      return writeInto({
        notes: notesOf(item),
        data,
        writtenAt: writeOptions.writtenAt ?? data.writtenAt,
        create: () => {
          if (!Ctor) throw new Error('Zotero.Item 构造器不可用，无法写入笔记');
          const note = new Ctor('note') as NoteRuntimeItem;
          note.parentItemID = item.id;
          note.libraryID = item.libraryID;
          return note;
        },
        tag: NOTE_TAG,
        createdReason: '已新建笔记',
      });
    },

    async scan(libraryId) {
      return (await this.scanWithStamps(libraryId)).notes;
    },

    /**
     * ????????**?????????**?
     *
     * `stamps` ???????????? ID ? ???????????????????
     * ?? Zotero ???????????????????????? base64 + gunzip??
     * ??? `stamps` ????????????????????????????
     */
    async scanWithStamps(libraryId, stamps = new Map<number, string>()): Promise<{ notes: NoteData[]; stamps: Map<number, string> }> {
      const notes = await notesInLibrary(libraryId, NOTE_TAG);
      const next = new Map<number, string>();
      const stampOf = (note: NoteRuntimeItem): string => `${note.dateModified ?? ''}|${note.version ?? ''}`;
      const unchanged = (group: NoteRuntimeItem[]): boolean =>
        group.length > 0 && group.every(note => stamps.get(note.id) === next.get(note.id));
      const out: NoteData[] = [];
      // ???????????????????????????? parent???????????
      const byHost = new Map<string, NoteRuntimeItem[]>();
      for (const note of notes) {
        next.set(note.id, stampOf(note));
        const key = note.parentItemID ? `item:${note.parentItemID}` : `note:${note.id}`;
        byHost.set(key, [...(byHost.get(key) ?? []), note]);
      }
      for (const group of byHost.values()) {
        if (unchanged(group)) continue;
        const assembled = await readFrom(group);
        if (assembled) out.push(await alignHostToParent(assembled.data, group));
      }
      const libraryNotes = await libraryGroups(libraryId);
      for (const note of [...libraryNotes.settings, ...libraryNotes.journals]) next.set(note.id, stampOf(note));
      const journalPagesOf = journalPages(libraryNotes.journals);
      for (const index of [...journalPagesOf.keys()].sort((left, right) => left - right)) {
        const group = journalPagesOf.get(index)!;
        if (unchanged(group)) continue;
        const assembled = await readFrom(group);
        if (assembled) out.push(assembled.data);
      }
      if (!unchanged(libraryNotes.settings)) {
        const assembled = await readFrom(libraryNotes.settings);
        if (assembled) out.push(assembled.data);
      }
      return { notes: out, stamps: next };
    },

    readLibrary: async (libraryId) => {
      const { settings, journals } = await libraryGroups(libraryId);
      const settingsData = await readFrom(settings);
      const pages = journalPages(journals);
      const records: NoteData['records'] = {};
      let base: { data: NoteData; note: NoteRuntimeItem } | null = null;
      for (const index of [...pages.keys()].sort((left, right) => left - right)) {
        const assembled = await readFrom(pages.get(index)!);
        if (!assembled) continue;
        base ??= assembled;
        mergeRecords(records, assembled.data.records);
      }
      if (!base && !settingsData) return null;
      return {
        data: {
          ...(base ?? settingsData!).data,
          records,
          ...(settingsData?.data.settings ? { settings: settingsData.data.settings } : {}),
        },
        note: (base ?? settingsData!).note,
      };
    },

    async writeLibrary(libraryId, data, writeOptions = {}) {
      const Ctor = zotero.Item;
      if (!Ctor) throw new Error('Zotero.Item 构造器不可用，无法写入库级笔记');
      const host = await ensureHost(libraryId);
      /** 容器条目下的子笔记：设置与期刊信息各自一条（超长仍按段切分）。 */
      const childNotes = async (tag: string): Promise<NoteRuntimeItem[]> => {
        const all = host ? notesOf(host) : [];
        return all.filter(note => note.getTags().some(entry => entry.tag === tag));
      };
      const createChild = (tag: string) => {
        const note = new Ctor('note') as NoteRuntimeItem;
        note.parentItemID = host ? host.id : null;
        note.libraryID = libraryId;
        note.addTag(tag);
        return note;
      };

      // 期刊信息按页拆成多条子笔记：标题写明范围，便于在条目列表里直接看懂内容。
      const entries = libraryEntries(data.records);
      const pageCount = Math.max(1, Math.ceil(entries.length / LIBRARY_JOURNAL_PAGE_SIZE));
      let journals: NoteWriteResult = { written: false, noteId: null, reason: '' };
      const reasons: string[] = [];
      let firstNoteId: number | null = null;
      for (let index = 1; index <= pageCount; index += 1) {
        const start = (index - 1) * LIBRARY_JOURNAL_PAGE_SIZE;
        const slice = entries.slice(start, start + LIBRARY_JOURNAL_PAGE_SIZE);
        const tag = journalPageTag(index);
        const title = entries.length
          ? `期刊信息 第 ${start + 1}–${start + slice.length} 条（共 ${entries.length} 条）`
          : '期刊信息';
        journals = await writeInto({
          notes: await childNotes(tag),
          data: { ...data, records: recordsOfEntries(slice) },
          writtenAt: writeOptions.writtenAt ?? data.writtenAt,
          create: () => createChild(tag),
          tag,
          title,
          createdReason: `已新建${title}`,
        });
        firstNoteId ??= journals.noteId;
        reasons.push(journals.reason);
      }
      // 页数变少时，把多出来的旧页连同其分段一起移到回收站。
      for (const [index, notes] of journalPages(host ? notesOf(host) : [])) {
        if (index <= pageCount) continue;
        for (const note of notes) await items?.trashTx?.(note.id);
      }

      let settingsResult: NoteWriteResult = { written: false, noteId: null, reason: '没有设置数据' };
      if (writeOptions.settings && Object.keys(writeOptions.settings).length) {
        settingsResult = await writeInto({
          notes: await childNotes(LIBRARY_SETTINGS_TAG),
          data: buildNoteData({ host: { kind: 'library', libraryId }, records: [], writtenAt: writeOptions.writtenAt ?? data.writtenAt }),
          writtenAt: writeOptions.writtenAt ?? data.writtenAt,
          settings: writeOptions.settings,
          create: () => createChild(LIBRARY_SETTINGS_TAG),
          tag: LIBRARY_SETTINGS_TAG,
          title: 'UI 设置',
          createdReason: '已新建设置笔记',
        });
      }

      // 迁移：旧的"独立库级笔记"内容已经在上面重写，连同多余段一起移到回收站。
      for (const legacy of await notesInLibrary(libraryId, LIBRARY_NOTE_TAG)) {
        await items?.trashTx?.(legacy.id);
      }

      return {
        written: journals.written || settingsResult.written,
        noteId: journals.noteId ?? settingsResult.noteId,
        reason: [journals.reason, settingsResult.reason].filter(Boolean).join('；'),
      };
    },

    async remove(item) {
      let removed = 0;
      for (const note of notesOf(item)) {
        if (!rawOf(note)) continue;
        await items?.trashTx?.(note.id);
        removed += 1;
      }
      return removed;
    },

    repairItemHosts,
  };
}

/** 按固定长度切分字符串；空串返回一段空内容，保证"至少一条笔记"。 */
function splitText(text: string, size: number): string[] {
  if (!text) return [''];
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += size) chunks.push(text.slice(index, index + size));
  return chunks;
}
