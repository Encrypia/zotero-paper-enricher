/**
 * Zotero Paper Enricher 的本机 MCP 端点访问层。
 *
 * 设计边界：
 * - 只与本机回环地址通信；端点地址来自插件写出的发现文件，不写死端口；
 * - 凭据只从插件的配对记录 + 凭据存储里读出，绝不打印、不落盘、不进错误消息；
 * - 只发 JSON-RPC 请求，不实现第二套 Zotero 读写逻辑。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const DISCOVERY_FILE = 'agent-endpoint.json';
export const CREDENTIALS_FILE = 'credentials.json';
export const TOKEN_PREFIX = 'peagent1';

const SERVICE_ID = 'zotero-paper-enricher-agent';

/** 端点发现文件的候选数据目录；环境变量优先。 */
export function dataDirectoryCandidates(env = process.env) {
  const list = [];
  if (env.DSH_ZOTERO_DATA) list.push(env.DSH_ZOTERO_DATA);
  if (env.ZOTERO_DATA_DIR) list.push(env.ZOTERO_DATA_DIR);
  list.push(join(homedir(), 'Zotero'), join(homedir(), 'zotero'), join(tmpdir(), 'Zotero'));
  // Windows 上常见的是独立安装目录（例如 E:\\Zotero）；逐盘探测避免让用户手填路径。
  if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJ') {
      list.push(`${letter}:\\Zotero`, `${letter}:\\zotero`);
    }
  }
  return [...new Set(list)];
}

/** 读取发现文件；找不到或格式不对时返回原因，而不是抛异常。 */
export function readDiscovery(env = process.env) {
  for (const directory of dataDirectoryCandidates(env)) {
    const path = join(directory, 'paper-enricher', DISCOVERY_FILE);
    if (!existsSync(path)) continue;
    try {
      const info = JSON.parse(readFileSync(path, 'utf8'));
      if (info && typeof info.url === 'string' && info.url.startsWith('http://127.0.0.1')) {
        return { ok: true, path, info };
      }
      return { ok: false, path, reason: '发现文件里的地址不是本机回环地址' };
    } catch (error) {
      return { ok: false, path, reason: `发现文件无法解析：${error.message}` };
    }
  }
  return { ok: false, path: null, reason: '没有找到 paper-enricher/agent-endpoint.json，请在 Zotero 里开启「AI 接入」' };
}

/** Zotero 配置目录候选（存放 prefs.js 与配对记录）。 */
export function profileCandidates(env = process.env) {
  const list = [];
  if (env.DSH_ZOTERO_PROFILE) list.push(env.DSH_ZOTERO_PROFILE);
  if (process.platform === 'win32' && env.APPDATA) {
    const root = join(env.APPDATA, 'Zotero', 'Zotero', 'Profiles');
    if (existsSync(root)) {
      for (const name of readdirSync(root)) list.push(join(root, name));
    }
  } else {
    list.push(join(homedir(), '.zotero', 'zotero'));
  }
  return list;
}

/** 从 prefs.js 里取出偏好；只解析 `user_pref("key", value);` 行。 */
export function readPrefs(text) {
  const prefs = new Map();
  for (const match of text.matchAll(/^user_pref\("([^"]+)",\s*(.+)\);$/gm)) {
    let value;
    try {
      value = JSON.parse(match[2]);
    } catch {
      continue;
    }
    // Zotero 把 JSON blob 存成字符串偏好，甚至会出现多包一层引号的情况；
    // 逐层解开直到不再是可解析的 JSON 文本为止（最多 3 层，避免异常数据死循环）。
    for (let depth = 0; depth < 3 && typeof value === 'string'; depth += 1) {
      const trimmed = value.trim();
      if (!trimmed) break;
      try {
        const next = JSON.parse(trimmed);
        value = next;
      } catch {
        break;
      }
    }
    prefs.set(match[1], value);
  }
  return prefs;
}

/** 已配对且未撤销、且有 read 权限的客户端。 */
export function pickActiveClient(clients) {
  if (!Array.isArray(clients)) return null;
  const usable = clients.filter(
    (entry) =>
      entry &&
      typeof entry.clientId === 'string' &&
      !entry.revokedAt &&
      Array.isArray(entry.permissions) &&
      entry.permissions.includes('read'),
  );
  // 有写收藏夹权限的优先：它同时具备读能力，少一次换绑。
  return usable.find((entry) => entry.permissions.includes('write_collection')) ?? usable[0] ?? null;
}

/** 组装 Bearer 凭据；secret 必须是凭据存储里的原值。 */
export function buildToken(clientId, secret) {
  if (typeof clientId !== 'string' || !clientId) return null;
  if (typeof secret !== 'string' || secret.length < 16) return null;
  return `${TOKEN_PREFIX}.${clientId}.${secret}`;
}

const TOKEN_PATTERN = /^peagent1\.[A-Za-z0-9-]{4,64}\.[A-Za-z0-9]{16,64}$/;

/** 校验一个候选 token 形状；只检查格式，不联网。 */
export function isWellFormedToken(value) {
  return typeof value === 'string' && TOKEN_PATTERN.test(value.trim());
}

/**
 * 已配对客户端的尝试顺序：有写权限的优先，其次最近配对的。
 *
 * 不排序的后果：旧只读客户端排在前面先通过鉴权，"已重配写权限"看起来却没生效。
 */
export function orderUsableClients(clients = []) {
  return [...clients].sort((left, right) => {
    const writeDiff =
      Number(right.permissions.includes('write_collection')) - Number(left.permissions.includes('write_collection'));
    if (writeDiff !== 0) return writeDiff;
    return String(right.pairedAt ?? '').localeCompare(String(left.pairedAt ?? ''));
  });
}

/**
 * 列出候选凭据，按可信度排序后由调用方逐个尝试。
 *
 * 为什么不是"只读一个"：`prefs.js` 里的配对记录只在 Zotero 写偏好时落盘，
 * 正在运行的实例可能还没写进去（表现为"已配对但 prefs 里没有"）。
 * 因此先用 prefs 里未撤销的客户端，再用凭据存储里形如 client-* 的条目兜底；
 * 真正的判断交给端点鉴权（401 即无效），不做任何猜测式放行。
 */
export function credentialCandidates(env = process.env) {
  const candidates = [];
  const seen = new Set();
  const push = (token, clientId, source) => {
    if (!token || seen.has(token)) return;
    seen.add(token);
    candidates.push({ token, clientId, source });
  };

  const explicit = env.DSH_ZOTERO_TOKEN?.trim();
  if (explicit) {
    if (!isWellFormedToken(explicit)) {
      return { candidates: [], reason: 'DSH_ZOTERO_TOKEN 不是形如 peagent1.<clientId>.<secret> 的凭据' };
    }
    push(explicit, explicit.split('.')[1], 'env');
    return { candidates };
  }

  const discovery = readDiscovery(env);
  const dataDirectory = discovery.path ? discovery.path.replace(/[\\/]paper-enricher[\\/][^\\/]+$/, '') : null;
  const credentialFile = dataDirectory ? join(dataDirectory, 'paper-enricher', CREDENTIALS_FILE) : null;
  let vault = {};
  if (credentialFile && existsSync(credentialFile)) {
    try {
      vault = JSON.parse(readFileSync(credentialFile, 'utf8')) ?? {};
    } catch {
      vault = {};
    }
  }

  // 1) prefs 里已配对且未撤销的客户端
  for (const profile of profileCandidates(env)) {
    const prefsPath = join(profile, 'prefs.js');
    if (!existsSync(prefsPath)) continue;
    const prefs = readPrefs(readFileSync(prefsPath, 'utf8'));
    const stored = prefs.get('extensions.zotero.paper-enricher.agent.clients');
    if (!Array.isArray(stored)) continue;
    const usable = orderUsableClients(
      stored.filter((client) => {
        if (!client?.clientId || client.revokedAt) return false;
        return Array.isArray(client.permissions) && client.permissions.includes('read');
      }),
    );
    for (const client of usable) {
      push(buildToken(client.clientId, vault[client.clientId]), client.clientId, `prefs:${profile}`);
    }
  }

  // 2) 上次自助配对保存的凭据
  const stored = readStoredToken(env);
  if (stored) push(stored.token, stored.clientId ?? stored.token.split('.')[1], `store:${stored.path}`);

  // 3) 凭据存储里像客户端 ID 的条目（prefs 还没落盘时的兜底）
  for (const [clientId, secret] of Object.entries(vault)) {
    if (!clientId.startsWith('client-')) continue;
    push(buildToken(clientId, secret), clientId, 'credentials');
  }

  return { candidates };
}

/** 单个最佳凭据（诊断展示用）；实际连接请用 credentialCandidates 逐个尝试。 */
export function resolveCredentials(env = process.env) {
  const { candidates, reason } = credentialCandidates(env);
  if (reason) return { ok: false, reason };
  const first = candidates[0];
  if (!first) {
    return {
      ok: false,
      reason: '没有可用的配对凭据；请在 Zotero 的「AI 接入」里生成配对码，或设置 DSH_ZOTERO_TOKEN',
    };
  }
  return { ok: true, token: first.token, clientId: first.clientId, source: first.source };
}

/** 把 SSE 或纯 JSON 响应正文归一成一个 JSON-RPC 对象。 */
export function parseRpcBody(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  if (raw.startsWith('{')) {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const dataLines = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);
  for (const line of dataLines.reverse()) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // 继续尝试上一条。
    }
  }
  return null;
}

/** 把工具结果信封压成"给模型看的值"：结构化的走结构化，文本走文本。 */
export function unwrapToolResult(payload) {
  const structured = payload?.result?.structuredContent;
  if (structured && typeof structured === 'object') return structured;
  const text = payload?.result?.content?.find?.((entry) => entry?.type === 'text')?.text;
  if (typeof text === 'string') {
    try {
      return JSON.parse(text);
    } catch {
      return { status: 'unknown', value: text, error: null, note: null, provenance: null };
    }
  }
  return null;
}

/** 一次会话的最小 MCP 客户端：initialize → 调用工具。 */
export class ZoteroMcpClient {
  constructor({ url, token, fetchImpl = globalThis.fetch, timeoutMs = 30_000 }) {
    this.url = url;
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.sessionId = null;
    this.nextId = 1;
  }

  async send(method, params, { notification = false } = {}) {
    if (typeof this.fetchImpl !== 'function') throw new Error('当前运行时没有 fetch，无法连接本机 MCP 端点');
    const body = JSON.stringify({
      jsonrpc: '2.0',
      ...(notification ? {} : { id: this.nextId++ }),
      method,
      params: params ?? {},
    });
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${this.token}`,
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    try {
      response = await this.fetchImpl(this.url, { method: 'POST', headers, body, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    const session = response.headers?.get?.('mcp-session-id');
    if (session) this.sessionId = session;
    const text = await response.text();
    if (!response.ok) {
      const parsed = parseRpcBody(text);
      const message = parsed?.error?.message ?? `HTTP ${response.status}`;
      throw new Error(`Zotero MCP 返回 ${response.status}：${message}`);
    }
    return parseRpcBody(text);
  }

  async initialize() {
    const init = await this.send('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'dsh-zotero-paper-enricher', version: '0.1.0' },
    });
    if (init?.error) throw new Error(`initialize 失败：${init.error.message ?? '未知原因'}`);
    await this.send('notifications/initialized', {}, { notification: true });
    return init?.result ?? null;
  }

  async callTool(name, args = {}) {
    const payload = await this.send('tools/call', { name, arguments: args });
    if (payload?.error) {
      throw new Error(`${name} 调用失败：${payload.error.message ?? '未知原因'}`);
    }
    const envelope = unwrapToolResult(payload);
    if (!envelope) throw new Error(`${name} 没有返回结果`);
    return envelope;
  }
}

/** 自助配对拿到的凭据落盘位置：只在用户目录，权限 0600，不进仓库。 */
export function tokenStorePath(env = process.env) {
  // DSH_HOME 优先：既符合 DSH 的目录约定，也让测试能指向临时目录。
  const base = env.DSH_HOME || homedir();
  return join(base, 'storages', 'zotero-paper-enricher', 'token.json');
}

/** 读取上次自助配对保存的凭据；文件损坏或格式不对都当作"没有"。 */
export function readStoredToken(env = process.env) {
  try {
    const path = tokenStorePath(env);
    if (!existsSync(path)) return null;
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    return isWellFormedToken(token) ? { token, clientId: parsed.clientId ?? null, path } : null;
  } catch {
    return null;
  }
}

/** 保存凭据（0600）。写失败不让连接失败，只是下次会再弹一次确认框。 */
export function storeToken(token, clientId = null, env = process.env) {
  try {
    const path = tokenStorePath(env);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ token, clientId, savedAt: new Date().toISOString() }, null, 2), {
      mode: 0o600,
    });
    return path;
  } catch {
    return null;
  }
}

/**
 * 自助配对：向端点 `POST /pair` 申请凭据。
 *
 * 端点会**在 Zotero 里弹确认框**（除非用户显式开启了自动放行），
 * 用户点「允许」后凭据只返回这一次；本函数把它交给调用方保存。
 * 端点未开放自助配对时返回失败原因，调用方回落到"请手动生成配对码"。
 */
export async function requestPairing({
  env = process.env,
  clientName = 'DeepSeek Harness',
  fetchImpl = globalThis.fetch,
  timeoutMs = 120_000,
} = {}) {
  const discovery = readDiscovery(env);
  if (!discovery.ok) return { ok: false, reason: discovery.reason };
  if (typeof fetchImpl !== 'function') return { ok: false, reason: '当前运行时没有 fetch' };
  const base = discovery.info.url.replace(/\/mcp$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(`${base}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientName }),
      signal: controller.signal,
    });
  } catch (error) {
    return { ok: false, reason: `配对请求失败：${error.message}` };
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (response.ok && parsed?.token) {
    return {
      ok: true,
      token: parsed.token,
      clientId: parsed.clientId ?? null,
      permissions: parsed.permissions ?? [],
    };
  }
  const message = parsed?.error?.message ?? `HTTP ${response.status}`;
  return { ok: false, reason: `配对未获批准：${message}`, status: response.status };
}

/**
 * 把插件配置转成"环境变量覆盖"。
 *
 * 与 dsh-opencode-go 的 `apiKeyEnv` 同一套约定：**配置里只放环境变量名**，
 * 密钥本体留在用户自己的环境里，不进入 profile 配置或仓库。
 * 也接受直接给 token（不推荐，但排障时可用）。
 */
export function buildEnv(config = {}, base = process.env) {
  const env = { ...base };
  const direct = typeof config.token === 'string' ? config.token.trim() : '';
  const envName = typeof config.tokenEnv === 'string' ? config.tokenEnv.trim() : '';
  if (direct) {
    env.DSH_ZOTERO_TOKEN = direct;
  } else if (envName && base[envName]) {
    env.DSH_ZOTERO_TOKEN = String(base[envName]).trim();
  }
  if (typeof config.url === 'string' && config.url.trim()) env.DSH_ZOTERO_URL = config.url.trim();
  if (typeof config.dataDirectory === 'string' && config.dataDirectory.trim()) {
    env.DSH_ZOTERO_DATA = config.dataDirectory.trim();
  }
  if (typeof config.profileDirectory === 'string' && config.profileDirectory.trim()) {
    env.DSH_ZOTERO_PROFILE = config.profileDirectory.trim();
  }
  return env;
}

/**
 * 建好客户端并完成握手。
 *
 * 顺序：逐个尝试已有候选凭据（env / 上次自助配对 / prefs 配对记录）→ 都被拒绝时
 * 走自助配对（Zotero 弹确认框）→ 用新凭据再试一次。
 * `autoPair: false` 可关闭最后一环（用于"只读诊断，不惊动用户"的场景）。
 */
export async function connectZotero(env = process.env, options = {}) {
  const discovery = readDiscovery(env);
  if (!discovery.ok) throw new Error(discovery.reason);
  const { candidates, reason } = credentialCandidates(env);
  if (reason) throw new Error(reason);
  const url = env.DSH_ZOTERO_URL || discovery.info.url;
  const failures = [];
  const attempt = async (candidate) => {
    // 默认 5 分钟：本机请求通常秒回，但"推荐"要抓引文与指标，30 秒会被自己截断，
    // 表现为客户端报"操作被中止"。个别更慢的工具在调用处显式给更长超时。
    const client = new ZoteroMcpClient({ url, token: candidate.token, timeoutMs: options.timeoutMs ?? 300_000 });
    const init = await client.initialize();
    return {
      client,
      info: {
        service: init?.serverInfo?.name ?? SERVICE_ID,
        pluginVersion: discovery.info.pluginVersion ?? init?.serverInfo?.version ?? 'unknown',
        protocolVersion: init?.agent?.protocolVersion ?? discovery.info.protocolVersion ?? 'unknown',
        contractsVersion: init?.agent?.contractsVersion ?? 'unknown',
        instanceId: discovery.info.instanceId ?? init?.agent?.instanceId ?? 'unknown',
        clientId: candidate.clientId,
        endpoint: discovery.path,
        url,
      },
    };
  };

  for (const candidate of candidates) {
    try {
      return await attempt(candidate);
    } catch (error) {
      failures.push(`${candidate.clientId}：${error.message}`);
    }
  }

  if (options.autoPair !== false) {
    const pairing = await requestPairing({ env, clientName: options.clientName ?? 'DeepSeek Harness' });
    if (pairing.ok) {
      storeToken(pairing.token, pairing.clientId, env);
      try {
        return await attempt({ token: pairing.token, clientId: pairing.clientId });
      } catch (error) {
        failures.push(`新配对客户端：${error.message}`);
      }
    } else {
      failures.push(pairing.reason);
    }
  }

  throw new Error(
    failures.length
      ? `无法连接 Zotero 插件（${failures.join('；')}）`
      : '没有可用的配对凭据；请在 Zotero 的「AI 接入」里生成配对码，或设置 DSH_ZOTERO_TOKEN',
  );
}
