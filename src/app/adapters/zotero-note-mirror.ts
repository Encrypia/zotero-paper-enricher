import type { RuntimeItem, RuntimeZotero } from '../runtime.js';

/**
 * 用 Zotero 自己的笔记承载插件数据，让插件补充的数据随 Zotero 同步走，不再占用 WebDAV 额度。
 *
 * 约定：
 * - 每个条目最多一条子笔记，正文里只放一段编码后的 JSON（`<pre class="pe-data">`）；
 * - 库级数据（模块设置、词库、无归属的引文/指标）放一条独立笔记；
 * - 笔记第一行是固定标题，Zotero 用首行当笔记标题，便于用户识别与排查；
 * - JSON 进笔记前会 base64（可用时再 deflate），避免 HTML 转义问题，也降低全文搜索噪音。
 */
export const NOTE_FORMAT = 'paper-enricher-note';
export const NOTE_SCHEMA = 1;
export const NOTE_TITLE = 'Paper Enricher 数据';
export const NOTE_TAG = 'paper-enricher-data';
export const LIBRARY_NOTE_TAG = 'paper-enricher-data-library';
export const NOTE_INTRO = '由「论文摘要与全文补全」插件自动维护，请勿手动编辑。';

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
  /** 仅库级笔记使用：模块设置/界面偏好/词库的快照（与 WebDAV 文档同一形状）。 */
  settings?: Record<string, unknown>;
}

export type NoteEncoding = 'base64' | 'base64+deflate';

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
  const writer = (stream.writable as { getWriter(): { write(chunk: Uint8Array): Promise<void>; close(): Promise<void> } }).getWriter();
  await writer.write(bytes);
  await writer.close();
  return new Uint8Array(await new ResponseCtor(stream.readable).arrayBuffer());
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

export function buildNoteHtml(body: NoteBody, hash: string): string {
  const escape = (value: string): string => value
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return [
    `<h1>${NOTE_TITLE}</h1>`,
    `<p>${NOTE_INTRO}</p>`,
    `<pre class="pe-data" data-format="${NOTE_FORMAT}" data-schema="${NOTE_SCHEMA}" data-encoding="${body.encoding}" data-hash="${escape(hash)}">${escape(body.text)}</pre>`,
  ].join('\n');
}

export interface ParsedNoteBody { format: string; schema: number; encoding: NoteEncoding; hash: string; text: string }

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
  if (encoding !== 'base64' && encoding !== 'base64+deflate') return null;
  const unescape = (value: string): string => value
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  return { format, schema, encoding, hash: unescape(attribute('data-hash') ?? ''), text: unescape(match[1]!.trim()) };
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

export interface NoteRuntimeItem extends RuntimeItem {
  setNote?(html: string): void;
  getNote?(): string;
  getNotes?(): number[];
}

export interface NoteMirror {
  /** 读该条目已有的镜像笔记；没有或格式不符时返回 null。 */
  read(item: RuntimeItem): Promise<{ data: NoteData; note: NoteRuntimeItem } | null>;
  /** 写入或更新；内容未变时返回 written=false。 */
  write(item: RuntimeItem, data: NoteData, options?: { writtenAt?: string }): Promise<{ written: boolean; noteId: number | null; reason: string }>;
  /** 扫描整库的镜像笔记（含库级笔记）。 */
  scan(libraryId: number): Promise<NoteData[]>;
  /** 读取库级笔记（独立笔记，不挂在任何条目下）。 */
  readLibrary(libraryId: number): Promise<{ data: NoteData; note: NoteRuntimeItem } | null>;
  /** 写入库级笔记；没有就建一条独立笔记。 */
  writeLibrary(libraryId: number, data: NoteData, options?: { writtenAt?: string; settings?: Record<string, unknown> }): Promise<{ written: boolean; noteId: number | null; reason: string }>;
  /** 删除该条目的镜像笔记（清理入口用）。 */
  remove(item: RuntimeItem): Promise<number>;
}

export function createNoteMirror(zotero: RuntimeZotero): NoteMirror {
  const items = zotero.Items;

  const parseNote = async (note: NoteRuntimeItem): Promise<NoteData | null> => {
    const parsed = parseNoteHtml(note.getNote?.() ?? '');
    if (!parsed || parsed.schema !== NOTE_SCHEMA) return null;
    try {
      const payload = await decodeNoteBody(parsed.encoding, parsed.text);
      const host = payload.host as NoteHost | undefined;
      const records = (payload.records ?? {}) as NoteData['records'];
      if (!host || typeof host.libraryId !== 'number') return null;
      const settings = payload.settings && typeof payload.settings === 'object' && !Array.isArray(payload.settings)
        ? payload.settings as Record<string, unknown>
        : undefined;
      return {
        format: NOTE_FORMAT, schema: NOTE_SCHEMA, host,
        writtenAt: typeof payload.writtenAt === 'string' ? payload.writtenAt : '',
        hash: noteHash(host, records), records, ...(settings ? { settings } : {}),
      };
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

  const readNote = async (item: RuntimeItem): Promise<{ data: NoteData; note: NoteRuntimeItem } | null> => {
    for (const note of notesOf(item)) {
      const data = await parseNote(note);
      if (data) return { data, note };
    }
    return null;
  };

  const libraryNotes = async (libraryId: number): Promise<NoteRuntimeItem[]> => {
    const ids = (await items?.getAll?.(libraryId, false, false, true)) ?? [];
    const out: NoteRuntimeItem[] = [];
    for (const id of ids) {
      const found = items?.get(id);
      if (!found) continue;
      if (!found.getTags().some(entry => entry.tag === LIBRARY_NOTE_TAG)) continue;
      out.push(found as NoteRuntimeItem);
    }
    return out;
  };

  const writeInto = async (note: NoteRuntimeItem | null, data: NoteData, writtenAt: string, create: () => NoteRuntimeItem, createdReason: string, settings?: Record<string, unknown>) => {
    const hash = noteHash(data.host, data.records);
    if (note) {
      const existing = await parseNote(note);
      const sameRecords = existing ? existing.hash === hash : false;
      const sameSettings = canonicalJson(existing?.settings ?? null) === canonicalJson(settings ?? null);
      if (sameRecords && sameSettings) return { written: false, noteId: note.id, reason: '内容未变化' };
    }
    const body = await encodeNoteBody({
      format: NOTE_FORMAT, schema: NOTE_SCHEMA, host: data.host, writtenAt, records: data.records,
      ...(settings ? { settings } : {}),
    });
    const html = buildNoteHtml(body, hash);
    if (note) {
      note.setNote?.(html);
      await note.saveTx({ skipAll: true });
      return { written: true, noteId: note.id, reason: '已更新笔记' };
    }
    const fresh = create();
    fresh.setNote?.(html);
    fresh.addTag(data.host.kind === 'library' ? LIBRARY_NOTE_TAG : NOTE_TAG);
    await fresh.saveTx();
    return { written: true, noteId: fresh.id, reason: createdReason };
  };

  return {
    read: readNote,

    async readLibrary(libraryId) {
      for (const note of await libraryNotes(libraryId)) {
        const data = await parseNote(note);
        if (data) return { data, note };
      }
      return null;
    },

    async writeLibrary(libraryId, data, options = {}) {
      const existing = await this.readLibrary(libraryId);
      const Ctor = zotero.Item;
      return writeInto(existing?.note ?? null, data, options.writtenAt ?? data.writtenAt, () => {
        if (!Ctor) throw new Error('Zotero.Item 构造器不可用，无法写入库级笔记');
        const note = new Ctor('note') as NoteRuntimeItem;
        note.libraryID = libraryId;
        return note;
      }, '已新建库级笔记', options.settings);
    },

    async write(item, data, options = {}) {
      const writtenAt = options.writtenAt ?? data.writtenAt;
      const hash = noteHash(data.host, data.records);
      const existing = await readNote(item);
      if (existing && existing.data.hash === hash) return { written: false, noteId: existing.note.id, reason: '内容未变化' };
      const body = await encodeNoteBody({ format: NOTE_FORMAT, schema: NOTE_SCHEMA, host: data.host, writtenAt, records: data.records });
      const html = buildNoteHtml(body, hash);
      if (existing) {
        existing.note.setNote?.(html);
        await existing.note.saveTx({ skipAll: true });
        return { written: true, noteId: existing.note.id, reason: '已更新笔记' };
      }
      const Ctor = zotero.Item;
      if (!Ctor) throw new Error('Zotero.Item 构造器不可用，无法写入笔记');
      const note = new Ctor('note') as NoteRuntimeItem;
      note.parentItemID = item.id;
      note.libraryID = item.libraryID;
      note.setNote?.(html);
      note.addTag(NOTE_TAG);
      await note.saveTx();
      return { written: true, noteId: note.id, reason: '已新建笔记' };
    },

    async scan(libraryId) {
      const ids = (await items?.getAll?.(libraryId, false, false, true)) ?? [];
      const out: NoteData[] = [];
      for (const id of ids) {
        const found = items?.get(id);
        if (!found) continue;
        const tags = found.getTags().map(entry => entry.tag);
        if (!tags.includes(NOTE_TAG) && !tags.includes(LIBRARY_NOTE_TAG)) continue;
        const data = await parseNote(found as NoteRuntimeItem);
        if (data) out.push(data);
      }
      return out;
    },

    async remove(item) {
      let removed = 0;
      for (const note of notesOf(item)) {
        if (!(await parseNote(note))) continue;
        await items?.trashTx?.(note.id);
        removed += 1;
      }
      return removed;
    },
  };
}
