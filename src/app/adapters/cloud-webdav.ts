import type { RuntimeZotero } from '../runtime.js';
import { MAX_SYNC_CHARS } from '../cloud-sync-model.js';

export interface WebDavConnection {
  directory: string;
  username: string;
  password: string;
  parentDirectory?: string;
  /** Pre-2026-10-29 root-level folder (`<root>/paper-enricher-sync/`); only used for a one-time move. */
  legacyDirectory?: string;
}
export interface WebDavDisplay { directory: string; username: string; parentDirectory?: string; legacyDirectory?: string }
export interface CloudResponse { status: number; body: string; etag: string | null }
export interface CloudTransport {
  identity: string;
  /** 同一云端的旧身份（例如插件目录搬过一次）；命中时仍复用本机基线，避免整份重传。 */
  identityAliases?: string[];
  /** Absolute collection URL; used for MOVE destinations and atomic creation. */
  directory?: string;
  request(method: 'GET' | 'PUT' | 'MKCOL' | 'MOVE' | 'DELETE', name: string, body?: string, condition?: Record<string, string>): Promise<CloudResponse>;
  /** Creates the plugin collection (and its zotero parent) when missing. */
  ensureDirectory?(): Promise<void>;
  /** Server-side MOVE of the plugin's own legacy files into the new folder; returns moved names. */
  adoptLegacy?(names: string[]): Promise<string[]>;
  /** Which legacy files still exist after an adoption attempt (used for a precise error). */
  probeLegacy?(names: string[]): Promise<string[]>;
  /** Verified server-specific atomic create + conditional update, without relaxing overwrite protection. */
  guardedWrite?(body: string, expectedEtag: string | null): Promise<void>;
  acceptsEtag?(etag: string | null): boolean;
}
interface WebDavRuntime { Sync?: { Storage?: { Mode?: { WebDAV?: new (options: Record<string, unknown>) => { getPassword(): Promise<string> } } } } }
export function describeZoteroWebDav(zotero: RuntimeZotero): WebDavDisplay {
  const get = (key: string) => zotero.Prefs?.get(`sync.storage.${key}`);
  if (get('protocol') !== 'webdav') throw new Error('请先在 Zotero 设置 → 同步 → 文件同步中选择 WebDAV 并验证服务器');
  const scheme = get('scheme'), address = get('url'), username = get('username');
  if (scheme !== 'https' || typeof address !== 'string' || typeof username !== 'string' || !username.trim() || username.includes(':')) throw new Error('请在 Zotero 中配置 HTTPS WebDAV 地址和账号');
  const url = new URL(`https://${address.replace(/\/+$/, '')}/`);
  if (url.username || url.password || url.search || url.hash) throw new Error('WebDAV 地址不能包含账号、密码或查询参数');
  // Keep the plugin folder inside the cloud zotero/ tree so it follows the same
  // WebDAV/backup layout the user already syncs; Zotero's own files are never enumerated.
  return {
    directory: `${url.href}zotero/paper-enricher-sync/`,
    parentDirectory: `${url.href}zotero/`,
    legacyDirectory: `${url.href}paper-enricher-sync/`,
    username,
  };
}
export async function readZoteroWebDav(zotero: RuntimeZotero): Promise<WebDavConnection> {
  const display = describeZoteroWebDav(zotero);
  const Constructor = (zotero as RuntimeZotero & WebDavRuntime).Sync?.Storage?.Mode?.WebDAV;
  if (!Constructor) throw new Error('当前 Zotero 无可用的 WebDAV 凭据读取接口，请升级 Zotero');
  let password: string;
  try { password = await new Constructor({}).getPassword(); } catch { throw new Error('无法读取 Zotero WebDAV 授权，请在 Zotero 中重新验证服务器'); }
  if (!password) throw new Error('Zotero 未保存 WebDAV 密码，请先验证服务器');
  return { ...display, password };
}
function basic(username: string, password: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes = new TextEncoder().encode(`${username}:${password}`); let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1], c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    result += alphabet[(n >>> 18) & 63]! + alphabet[(n >>> 12) & 63]! + (b === undefined ? '=' : alphabet[(n >>> 6) & 63]!) + (c === undefined ? '=' : alphabet[n & 63]!);
  }
  return `Basic ${result}`;
}
const SYNC_FILE_NAMES = ['', 'settings-v1.json', 'data-v2.json', 'head-v3.json', 'conditional-write-check.txt'];
function isSyncFileName(name: string): boolean {
  return SYNC_FILE_NAMES.includes(name) || /^(probe|upload|snapshot|segment)-[a-z0-9-]+\.json$/.test(name);
}
export function createCloudWebDav(zotero: RuntimeZotero, connection: WebDavConnection, documentName = 'settings-v1.json'): CloudTransport {
  if (!isSyncFileName(documentName)) throw new Error('非法同步文件名');
  const authorization = basic(connection.username, connection.password);
  const send = async (method: 'GET' | 'PUT' | 'MKCOL' | 'MOVE' | 'DELETE', url: string, name: string, body?: string, condition: Record<string, string> = {}): Promise<CloudResponse> => {
    if (!zotero.HTTP) throw new Error('Zotero HTTP 不可用');
    let response;
    try {
      response = await zotero.HTTP.request(method, url, {
        headers: { Authorization: authorization, 'Content-Type': 'application/json; charset=utf-8', ...condition },
        // Plugin caches can be several MiB; allow slow WebDAV uploads without weakening CAS.
        body, responseType: 'text', timeout: body ? Math.min(600000, 20000 + Math.ceil(new TextEncoder().encode(body).length / 65536) * 1000) : method === 'GET' && (name === 'data-v2.json' || /^(snapshot|segment)-/.test(name)) ? 120000 : 20000, successCodes: Array.from({ length: 500 }, (_, i) => i + 100),
        followRedirects: false, errorDelayMax: 0, noRetryOnThrottle: true, logBodyLength: 0,
      });
    } catch { throw new Error('WebDAV 网络连接失败或超时，未推进同步状态；请稍后重试'); }
    const text = response.responseText ?? '';
    if (text.length > MAX_SYNC_CHARS) throw new Error('同步响应超过 64 MiB 上限');
    if (response.responseURL && response.responseURL !== url) throw new Error('WebDAV 返回了重定向，已停止同步');
    let etag: string | null = null;
    try { etag = response.getResponseHeader?.('ETag') ?? null; } catch { /* missing header is handled before writes */ }
    return { status: response.status, body: text, etag };
  };
  const transport: CloudTransport = {
    identity: JSON.stringify([connection.directory, connection.username]),
    directory: connection.directory,
    /**
     * 目录变化前的身份也算同一云端。
     *
     * 0.3.153 把插件目录从 `<root>/paper-enricher-sync/` 移到 `<root>/zotero/paper-enricher-sync/`，
     * 而身份里包含目录 —— 升级后 `sameIdentity` 为假，本地基线（以及"把旧目录文件搬过来"的
     * 采纳逻辑）都会被丢弃，结果是整份快照重新上传。这里列出旧身份，让升级只需要一次 MOVE。
     */
    identityAliases: connection.legacyDirectory
      ? [JSON.stringify([connection.legacyDirectory, connection.username])]
      : [],
    async request(method, name, body, condition = {}) {
      if (!isSyncFileName(name)) throw new Error('非法同步文件名');
      return send(method, connection.directory + name, name, body, condition);
    },
    async ensureDirectory() {
      // Creating the parent first keeps the plugin folder inside the requested zotero/ tree.
      if (connection.parentDirectory) checkCloudStatus((await send('MKCOL', connection.parentDirectory, 'zotero/')).status, [200, 201, 405]);
      checkCloudStatus((await send('MKCOL', connection.directory, '')).status, [200, 201, 405]);
    },
    async adoptLegacy(names) {
      if (!connection.legacyDirectory) return [];
      const moved: string[] = [];
      for (const name of names) {
        if (!['data-v2.json', 'settings-v1.json'].includes(name)) throw new Error('非法同步文件名');
        const source = connection.legacyDirectory + name;
        const existing = await send('GET', source, name);
        if (existing.status !== 200) continue;
        const result = await send('MOVE', source, name, undefined, {
          Destination: connection.directory + name,
          Overwrite: 'F',
        });
        if ([200, 201, 204].includes(result.status)) moved.push(name);
      }
      return moved;
    },
    async probeLegacy(names) {
      if (!connection.legacyDirectory) return [];
      const present: string[] = [];
      for (const name of names) {
        if (!['data-v2.json', 'settings-v1.json'].includes(name)) throw new Error('非法同步文件名');
        const existing = await send('GET', connection.legacyDirectory + name, name);
        if (existing.status === 200) present.push(name);
      }
      return present;
    },
    acceptsEtag: safeServerEtag,
    async guardedWrite(body, expectedEtag) {
      await verifyCloudWrites(transport);
      if (expectedEtag !== null) {
        if (!safeServerEtag(expectedEtag)) throw new Error('网盘 ETag 无效，已停止上传');
        const updated = await transport.request('PUT', documentName, body, { 'If-Match': expectedEtag });
        checkCloudStatus(updated.status, [200, 201, 204], updated.body);
      } else {
        const stage = temporaryName('upload');
        try {
          const staged = await transport.request('PUT', stage, body);
          checkCloudStatus(staged.status, [200, 201, 204], staged.body);
          const committed = await transport.request('MOVE', stage, undefined, { Destination: connection.directory + documentName, Overwrite: 'F' });
          if ([409, 412].includes(committed.status)) throw new Error('云端已由另一台电脑创建，请重新同步以先恢复云端数据');
          checkCloudStatus(committed.status, [201, 204], committed.body);
        } finally {
          // A failed MOVE only removes our unique staging file, never the shared sync file.
          try { await transport.request('DELETE', stage); } catch { /* orphaned staging file is harmless */ }
        }
      }
      const verified = await transport.request('GET', documentName);
      checkCloudStatus(verified.status, [200], verified.body);
      if (verified.body !== body) throw new Error('上传后云端内容已变化，未推进本机同步基线，请重新同步');
    },
  };
  return transport;
}
const verifiedAtomicServers = new Set<string>();
function temporaryName(prefix: 'upload' | 'probe'): string { return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}.json`; }

/** Probes MOVE/conditional-write support once per transport; the plugin must not write blindly. */
export async function verifyCloudWrites(transport: CloudTransport): Promise<void> {
  if (verifiedAtomicServers.has(transport.identity)) return;
  if (!transport.directory) return;
  await verifyAtomicWrites(transport, transport.directory);
  verifiedAtomicServers.add(transport.identity);
}

/** Content-addressed immutable files (snapshots/segments) never overwrite a shared name. */
export async function putImmutableFile(transport: CloudTransport, name: string, body: string): Promise<void> {
  const response = await transport.request('PUT', name, body, { 'If-None-Match': '*' });
  if (response.status === 412) {
    const existing = await transport.request('GET', name);
    checkCloudStatus(existing.status, [200]);
    if (existing.body !== body) throw new Error('云端同步文件内容冲突，已停止同步');
    return;
  }
  checkCloudStatus(response.status, [200, 201, 204]);
}

/** Atomic create/MOVE or If-Match update for the small shared head file, followed by a read-back check. */
export async function writeCloudFile(transport: CloudTransport, name: string, body: string, expectedEtag: string | null): Promise<CloudResponse> {
  if (expectedEtag !== null) {
    if (!(transport.acceptsEtag?.(expectedEtag) ?? strongEtag(expectedEtag))) throw new Error('网盘未返回强 ETag，为避免覆盖其他电脑已禁止上传');
    checkCloudStatus((await transport.request('PUT', name, body, { 'If-Match': expectedEtag })).status, [200, 201, 204]);
  } else if (transport.directory) {
    await verifyCloudWrites(transport);
    const stage = temporaryName('upload');
    try {
      checkCloudStatus((await transport.request('PUT', stage, body)).status, [200, 201, 204]);
      const committed = await transport.request('MOVE', stage, undefined, { Destination: transport.directory + name, Overwrite: 'F' });
      if ([409, 412].includes(committed.status)) throw new Error('云端已由另一台电脑创建，请重新同步以先恢复云端数据');
      checkCloudStatus(committed.status, [201, 204]);
    } finally {
      try { await transport.request('DELETE', stage); } catch { /* orphaned staging file is harmless */ }
    }
  } else {
    const created = await transport.request('PUT', name, body, { 'If-None-Match': '*' });
    if (created.status === 412) throw new Error('云端已由另一台电脑创建，请重新同步以先恢复云端数据');
    checkCloudStatus(created.status, [200, 201, 204]);
  }
  const verified = await transport.request('GET', name);
  checkCloudStatus(verified.status, [200]);
  if (verified.body !== body) throw new Error('上传后云端内容已变化，未推进本机同步基线，请重新同步');
  return verified;
}
// Jianguoyun emits an unquoted opaque ETag; use its exact value only after a real stale-write rejection probe.
function safeServerEtag(etag: string | null): boolean { return strongEtag(etag) || Boolean(etag && !etag.startsWith('W/') && /^[A-Za-z0-9_+/.=-]{8,256}$/.test(etag)); }
async function verifyAtomicWrites(transport: CloudTransport, directory: string): Promise<void> {
  const target = temporaryName('probe'), stage = temporaryName('probe');
  const first = 'paper-enricher atomic probe v1', second = 'paper-enricher atomic probe v2';
  const fail = () => { throw new Error('网盘未正确支持条件更新或禁止覆盖移动，已禁止上传'); };
  try {
    checkCloudStatus((await transport.request('PUT', stage, first)).status, [200, 201, 204]);
    checkCloudStatus((await transport.request('MOVE', stage, undefined, { Destination: directory + target, Overwrite: 'F' })).status, [201, 204]);
    const before = await transport.request('GET', target);
    checkCloudStatus(before.status, [200]);
    if (before.body !== first || !safeServerEtag(before.etag)) fail();
    checkCloudStatus((await transport.request('PUT', target, second, { 'If-Match': before.etag! })).status, [200, 201, 204]);
    const newer = await transport.request('GET', target);
    checkCloudStatus(newer.status, [200]);
    if (newer.body !== second || !safeServerEtag(newer.etag) || newer.etag === before.etag) fail();
    const stale = await transport.request('PUT', target, first, { 'If-Match': before.etag! });
    if (stale.status !== 412) fail();
    checkCloudStatus((await transport.request('PUT', stage, first)).status, [200, 201, 204]);
    const collision = await transport.request('MOVE', stage, undefined, { Destination: directory + target, Overwrite: 'F' });
    if (![409, 412].includes(collision.status)) fail();
    const retained = await transport.request('GET', target);
    if (retained.status !== 200 || retained.body !== second || retained.etag !== newer.etag) fail();
  } finally {
    for (const name of [stage, target]) { try { await transport.request('DELETE', name); } catch { /* only unique disposable probe files */ } }
  }
}
export function strongEtag(value: string | null): boolean { return Boolean(value && /^"[^"\r\n]*"$/.test(value)); }
/**
 * 把网盘返回的非预期状态翻译成给用户看的原因。
 *
 * 403 不能一律说成「授权失败」：坚果云等网盘在**本月上传流量用完**时也返回 403，
 * 用户按提示重新验证服务器也没用。这里把服务器自己的说明带出来，并点明常见的真实原因。
 */
const QUOTA_HINT = /流量|配额|空间|容量|超出|逾|已满|上限|quota|insufficient|storage|limit|exceed/i;

function responseExcerpt(body: string | null | undefined): string {
  const text = String(body ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

export function checkCloudStatus(status: number, accepted: number[], body?: string | null): void {
  if (accepted.includes(status)) return;
  if (status === 412) throw new Error('云端刚被另一台电脑修改，请重新同步');
  if (status === 429) throw new Error('网盘请求频率受限，请稍后重试');
  if (status === 507) throw new Error('网盘空间已满（HTTP 507），已停止同步；请清理云端文件或更换网盘');
  if (status === 503) throw new Error('网盘服务暂时不可用（HTTP 503），已停止同步；请稍后重试');
  const excerpt = responseExcerpt(body);
  if (status === 401) {
    throw new Error(
      `WebDAV 授权失败（HTTP 401）${excerpt ? `：${excerpt}` : ''}；请在 Zotero → 设置 → 同步 → 文件同步中重新验证服务器`,
    );
  }
  if (status === 403) {
    const quota = QUOTA_HINT.test(String(body ?? ''));
    throw new Error(
      quota
        ? `网盘拒绝写入（HTTP 403）${excerpt ? `：${excerpt}` : ''}；多半是流量或配额已用完，请到网盘查看用量，或等下个计费周期再同步`
        : `网盘拒绝访问（HTTP 403）${excerpt ? `：${excerpt}` : ''}；若在 Zotero 里重新验证服务器后仍报此错，请检查网盘的写入权限、本月流量与剩余空间`,
    );
  }
  throw new Error(`WebDAV 返回 HTTP ${status}${excerpt ? `：${excerpt}` : ''}，已停止同步`);
}
export async function verifyConditionalWrites(transport: CloudTransport): Promise<void> {
  const name = 'conditional-write-check.txt';
  const initial = await transport.request('GET', name);
  checkCloudStatus(initial.status, [200, 404]);
  if (initial.status === 404) checkCloudStatus((await transport.request('PUT', name, 'paper-enricher sync check', { 'If-None-Match': '*' })).status, [200, 201, 204, 412]);
  // Only this disposable probe is touched if a server ignores conditions.
  const create = await transport.request('PUT', name, 'paper-enricher sync check', { 'If-None-Match': '*' });
  const replace = await transport.request('PUT', name, 'paper-enricher sync check', { 'If-Match': '"paper-enricher-deliberately-invalid-etag"' });
  if (create.status !== 412 || replace.status !== 412) throw new Error('网盘未正确支持条件写入，为避免双端覆盖已禁止上传');
}
