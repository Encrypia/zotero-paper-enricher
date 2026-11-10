import { checkCloudStatus, putImmutableFile, verifyCloudWrites, writeCloudFile, type CloudTransport } from './adapters/cloud-webdav.js';
import { encodeSyncDocument, parseSyncDocument, stable, validateSnapshot, MAX_SYNC_CHARS, type SyncSnapshot } from './cloud-sync-model.js';

export const HEAD_FILE = 'head-v3.json';
const HEAD_FORMAT = 'paper-enricher-sync-head';
const SEGMENT_FORMAT = 'paper-enricher-sync-segment';
const DOCUMENT_VERSION = 3;
const MAX_HEAD_CHARS = 1024 * 1024;
const MAX_SEGMENTS = 10_000;
const COMPACT_SEGMENTS = 64;
const COMPACT_BYTES = 4 * 1024 * 1024;
/** 段总量要达到快照的这个比例才值得重传整份快照。 */
const COMPACT_RATIO = 0.5;

/**
 * 压缩阈值：段总量到这个字节数才值得重传快照。
 *
 * 压缩要上传一份完整快照（本机约 29 MB），换来的只是别处少下载几个小段；
 * 所以除了 4 MB 下限，还要求达到当前快照大小的一半 —— 大库不会因为几 MB 的改动就整份重传。
 */
export function compactThreshold(snapshotSize: number): number {
  return Math.max(COMPACT_BYTES, Math.floor(Math.max(0, snapshotSize) * COMPACT_RATIO));
}

export interface RemoteFileRef { file: string; revision: number; hash: string; size: number }
export interface RemoteHead { format: typeof HEAD_FORMAT; version: 3; revision: number; snapshot: RemoteFileRef; segments: RemoteFileRef[] }
export interface RemoteRead {
  head: RemoteHead | null;
  etag: string | null;
  data: SyncSnapshot | null;
  /** Legacy data-v2.json body; reused as the first snapshot without uploading it again. */
  legacyBody?: string;
  /** Legacy settings-v1.json content when no v2 snapshot exists. */
  legacySettings?: SyncSnapshot;
}

const plain = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
function invalid(): never { throw new Error('云端增量同步文件格式无效，已停止同步'); }

/** Deterministic non-cryptographic content hash used only for change detection. */
export function contentHash(text: string): string {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 16777619);
    h2 = Math.imul(h2 ^ code, 2246822519);
    h2 ^= h1 >>> 13;
  }
  const mix = (value: number) => (value >>> 0).toString(16).padStart(8, '0');
  return mix(h1) + mix(h2);
}
export function textSize(text: string): number { return new TextEncoder().encode(text).length; }

function fileRef(value: unknown, maxRevision: number, kind: 'snapshot' | 'segment'): RemoteFileRef {
  if (!plain(value)) invalid();
  const { file, revision, hash, size } = value;
  if (typeof file !== 'string' || !new RegExp(`^${kind}-[a-z0-9-]+\\.json$`).test(file)) invalid();
  if (!Number.isInteger(revision) || (revision as number) < 1 || (revision as number) > maxRevision) invalid();
  if (typeof hash !== 'string' || !/^[0-9a-f]{16}$/.test(hash)) invalid();
  if (!Number.isInteger(size) || (size as number) < 0 || (size as number) > MAX_SYNC_CHARS) invalid();
  return { file, revision: revision as number, hash, size: size as number };
}
function parseHead(body: string): RemoteHead {
  if (body.length > MAX_HEAD_CHARS) invalid();
  let value: unknown;
  try { value = JSON.parse(body); } catch { return invalid(); }
  if (!plain(value) || value.format !== HEAD_FORMAT || value.version !== DOCUMENT_VERSION) invalid();
  const revision = value.revision;
  if (!Number.isInteger(revision) || (revision as number) < 1) invalid();
  const snapshot = fileRef(value.snapshot, revision as number, 'snapshot');
  if (!Array.isArray(value.segments) || value.segments.length > MAX_SEGMENTS) invalid();
  const segments = value.segments.map(entry => fileRef(entry, revision as number, 'segment'));
  let expected = snapshot.revision + 1;
  for (const segment of segments) {
    if (segment.revision !== expected) invalid();
    expected += 1;
  }
  if (expected - 1 !== revision) invalid();
  return { format: HEAD_FORMAT, version: 3, revision: revision as number, snapshot, segments };
}
function parseSegment(body: string, ref: RemoteFileRef): Record<string, unknown> {
  if (textSize(body) !== ref.size) invalid();
  if (contentHash(body) !== ref.hash) invalid();
  let value: unknown;
  try { value = JSON.parse(body); } catch { return invalid(); }
  if (!plain(value) || value.format !== SEGMENT_FORMAT || value.version !== DOCUMENT_VERSION || value.revision !== ref.revision || !plain(value.changes)) invalid();
  if (Object.keys(value.changes).length > 100_000) invalid();
  for (const [key, entry] of Object.entries(value.changes)) {
    if (entry === null) continue;
    validateSnapshot({ [key]: entry });
  }
  return value.changes;
}
class RemoteFileMissing extends Error {}
async function readFile(transport: CloudTransport, ref: RemoteFileRef): Promise<string> {
  const response = await transport.request('GET', ref.file);
  if (response.status === 404) throw new RemoteFileMissing(ref.file);
  checkCloudStatus(response.status, [200]);
  if (textSize(response.body) !== ref.size || contentHash(response.body) !== ref.hash) throw new Error('云端同步文件校验失败，已停止同步');
  return response.body;
}
function applyChanges(data: SyncSnapshot, changes: Record<string, unknown>): SyncSnapshot {
  const next: SyncSnapshot = { ...data };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete next[key];
    else next[key] = validateSnapshot({ [key]: value })[key];
  }
  return validateSnapshot(next);
}
interface ReadOptions {
  transport: CloudTransport;
  base: SyncSnapshot | null;
  revision: number | null;
  /** Hash of the head's snapshot file when the checkpoint was written; detects a recreated remote. */
  fingerprint?: string | null;
  initialize: boolean;
  ensureDirectory(): Promise<void>;
  forceFull?: boolean;
}

export async function readIncrementalRemote(options: ReadOptions): Promise<RemoteRead> {
  try {
    return await readOnce(options);
  } catch (error) {
    // A compacted/cleaned remote may have removed the exact segment a stale checkpoint needs.
    // Fall back once to the newest snapshot instead of failing until a full reset.
    if (error instanceof RemoteFileMissing && !options.forceFull) {
      return readOnce({ ...options, forceFull: true, base: null, revision: null });
    }
    throw error;
  }
}

async function readOnce(options: ReadOptions): Promise<RemoteRead> {
  const { transport } = options;
  const get = async (name: string) => {
    let response = await transport.request('GET', name);
    if (response.status === 409 && options.initialize) {
      await options.ensureDirectory();
      response = await transport.request('GET', name);
    }
    // Some servers answer 409 while the plugin collection does not exist yet; that is "no data",
    // never a reason to create folders during a read-only sync.
    if (response.status === 409) return { status: 404, body: '', etag: null };
    checkCloudStatus(response.status, [200, 404]);
    return response;
  };
  const headResponse = await get(HEAD_FILE);
  if (headResponse.status === 404) {
    const snapshot = await get('data-v2.json');
    if (snapshot.status === 200) {
      return { head: null, etag: null, data: parseSyncDocument(snapshot.body), legacyBody: snapshot.body };
    }
    const settings = await get('settings-v1.json');
    if (settings.status === 200) return { head: null, etag: null, data: null, legacySettings: parseSyncDocument(settings.body) };
    return { head: null, etag: null, data: null };
  }
  const head = parseHead(headResponse.body);
  const sameRemote = !options.fingerprint || options.fingerprint === head.snapshot.hash;
  if (!options.forceFull && options.base && sameRemote && options.revision === head.revision) {
    return { head, etag: headResponse.etag, data: options.base };
  }
  // A recreated remote (same revision, different snapshot) must not be trusted as a shared baseline.
  const canContinue = !options.forceFull && sameRemote && options.base && options.revision !== null
    && options.revision >= head.snapshot.revision && options.revision <= head.revision;
  let data: SyncSnapshot;
  let from: number;
  if (canContinue) {
    data = options.base!;
    from = options.revision!;
  } else {
    data = parseSyncDocument(await readFile(transport, head.snapshot));
    from = head.snapshot.revision;
  }
  for (const segment of head.segments) {
    if (segment.revision <= from) continue;
    data = applyChanges(data, parseSegment(await readFile(transport, segment), segment));
    from = segment.revision;
  }
  if (from !== head.revision) invalid();
  return { head, etag: headResponse.etag, data: validateSnapshot(data) };
}

interface WriteOptions {
  transport: CloudTransport;
  data: SyncSnapshot;
  remote: RemoteRead;
  ensureDirectory(): Promise<void>;
  /** 强制重写一份完整快照（清理旧格式记录/冲突归档后瘦身）。 */
  compact?: boolean;
}
export interface RemoteWriteResult { head: RemoteHead; etag: string | null }

export async function writeIncrementalRemote(options: WriteOptions): Promise<RemoteWriteResult> {
  const { transport, data, remote } = options;
  await verifyCloudWrites(transport);
  if (!remote.head) {
    await options.ensureDirectory();
    let body: string;
    let name: string;
    let hash: string;
    if (remote.legacyBody && remote.data && stable(data) === stable(remote.data)) {
      body = remote.legacyBody;
      name = uniqueName('snapshot', 1);
      let moved = false;
      if (transport.directory) {
        const movedResponse = await transport.request('MOVE', 'data-v2.json', undefined, {
          Destination: transport.directory + name,
          Overwrite: 'F',
        });
        moved = [200, 201, 204].includes(movedResponse.status);
      }
      // Verify the rename kept the exact bytes; otherwise re-create the body under the new name.
      if (moved) {
        const copied = await transport.request('GET', name);
        moved = copied.status === 200 && copied.body === body;
      }
      if (!moved) await putImmutableFile(transport, name, body);
      hash = contentHash(body);
    } else {
      body = encodeSyncDocument(data, 2);
      name = uniqueName('snapshot', 1);
      hash = contentHash(body);
      await putImmutableFile(transport, name, body);
    }
    const head: RemoteHead = {
      format: HEAD_FORMAT,
      version: 3,
      revision: 1,
      snapshot: { file: name, revision: 1, hash, size: textSize(body) },
      segments: [],
    };
    const written = await writeCloudFile(transport, HEAD_FILE, JSON.stringify(head), null);
    if (remote.legacyBody) {
      // The superseded v2 file is only deleted after the head exists, so a failure never loses data.
      try { await transport.request('DELETE', 'data-v2.json'); } catch { /* leftover is harmless */ }
    }
    return { head, etag: written.etag };
  }
  const head = remote.head;
  const changes = diff(remote.data ?? {}, data);
  if (!Object.keys(changes).length) return { head, etag: remote.etag };
  if (remote.etag === null) throw new Error('网盘未返回强 ETag，为避免覆盖其他电脑已禁止上传');
  const revision = head.revision + 1;
  const ordered = Object.fromEntries(Object.keys(changes).sort().map(key => [key, changes[key]]));
  const segmentBody = JSON.stringify({ format: SEGMENT_FORMAT, version: DOCUMENT_VERSION, revision, changes: ordered });
  if (segmentBody.length > MAX_SYNC_CHARS) throw new Error('同步增量超过 64 MiB 上限');
  const segmentName = uniqueName('segment', revision);
  const segment: RemoteFileRef = { file: segmentName, revision, hash: contentHash(segmentBody), size: textSize(segmentBody) };
  await putImmutableFile(transport, segmentName, segmentBody);
  let nextHead: RemoteHead = { ...head, revision, segments: [...head.segments, segment] };
  const segmentBytes = nextHead.segments.reduce((total, entry) => total + entry.size, 0);
  let obsolete: RemoteFileRef[] | null = null;
  if (options.compact || nextHead.segments.length >= COMPACT_SEGMENTS || segmentBytes >= compactThreshold(head.snapshot.size)) {
    const snapshotBody = encodeSyncDocument(data, 2);
    const snapshotHash = contentHash(snapshotBody);
    if (snapshotHash === head.snapshot.hash) {
      // 内容和现有快照完全一样：只把段清掉、把快照的版本号推到当前 revision，不重传正文。
      nextHead = { ...nextHead, snapshot: { ...head.snapshot, revision }, segments: [] };
      obsolete = [...head.segments, segment];
    } else {
      const snapshotName = uniqueName('snapshot', revision);
      await putImmutableFile(transport, snapshotName, snapshotBody);
      nextHead = {
        ...nextHead,
        snapshot: { file: snapshotName, revision, hash: snapshotHash, size: textSize(snapshotBody) },
        segments: [],
      };
      obsolete = [head.snapshot, ...head.segments, segment];
    }
  }
  const written = await writeCloudFile(transport, HEAD_FILE, JSON.stringify(nextHead), remote.etag);
  if (obsolete) {
    // New readers can fall back to the new snapshot; stale writers are already blocked by the head CAS.
    for (const ref of obsolete) {
      try { await transport.request('DELETE', ref.file); } catch { /* leftover immutable files are harmless */ }
    }
  }
  return { head: nextHead, etag: written.etag };
}

function diff(previous: SyncSnapshot, next: SyncSnapshot): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    const before = previous[key], after = next[key];
    if (before === undefined && after === undefined) continue;
    if (stable(before) === stable(after)) continue;
    changes[key] = after === undefined ? null : after;
  }
  return changes;
}
function uniqueName(kind: 'snapshot' | 'segment', revision: number): string {
  return `${kind}-${revision}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}.json`;
}
