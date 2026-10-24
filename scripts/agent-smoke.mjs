/**
 * Agent 端点冒烟测试：以真实 MCP 客户端的身份走一遍握手。
 *
 * 用法：
 *   node scripts/agent-smoke.mjs                       # 不带凭据：验证未授权被拒
 *   node scripts/agent-smoke.mjs <token>               # 带凭据：完整握手
 *   node scripts/agent-smoke.mjs --token-file work/agent-token.txt
 *
 * 输出：逐条写入 work/agent-handshake.log（凭据一律脱敏）。
 */
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const discoveryPath = join(root, 'work', 'agent-discovery.json');
const logPath = join(root, 'work', 'agent-handshake.log');

/** 发现文件由插件写在 Zotero 数据目录；测试时从环境变量或默认位置读取。 */
function readDiscovery() {
  const candidates = [
    process.env.PE_DISCOVERY,
    process.argv.find((arg) => arg.startsWith('--discovery='))?.slice('--discovery='.length),
    'E:\\Zotero\\paper-enricher\\agent-endpoint.json',
    discoveryPath,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return { path: candidate, info: JSON.parse(readFileSync(candidate, 'utf8')) };
  }
  throw new Error('找不到 agent-endpoint.json；请先开启 AI 接入');
}

function resolveToken() {
  const fileArg = process.argv.find((arg) => arg.startsWith('--token-file='))?.slice('--token-file='.length);
  const positional = process.argv[2];
  let raw = null;
  if (fileArg) raw = readFileSync(join(root, fileArg), 'utf8');
  else if (positional && !positional.startsWith('--')) raw = positional;
  else {
    const local = join(root, 'work', 'agent-token.txt');
    if (existsSync(local)) raw = readFileSync(local, 'utf8');
  }
  if (!raw) return null;

  // 用户常把整段「凭据：xxx」贴进来，也可能带缩进或换行。
  // 凭据形如 peagent1.<clientId>.<secret>，直接按格式提取，避免手工清理出错。
  const match = /peagent1\.[A-Za-z0-9._-]+/.exec(raw);
  if (match) return match[0];
  const trimmed = raw.trim();
  if (trimmed.startsWith('peagent1.') && !/\s/.test(trimmed)) return trimmed;
  throw new Error('凭据格式不对：应形如 peagent1.client-xxx.secret，请重新复制「凭据」那一行');
}

function mask(text) {
  if (!text) return text;
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <token>')
    .replace(/"(token|authorization)"\s*:\s*"[^"]*"/gi, '"$1":"<masked>"');
}

const lines = [];
function log(direction, payload) {
  const line = `${new Date().toISOString()} ${direction} ${mask(typeof payload === 'string' ? payload : JSON.stringify(payload))}`;
  lines.push(line);
  console.log(line);
}

function post(url, body, token, sessionId) {
  const target = new URL(url);
  const data = JSON.stringify(body);
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'content-length': Buffer.byteLength(data),
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (sessionId) headers['mcp-session-id'] = sessionId;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname,
        method: 'POST',
        headers,
        // 服务端按 HTTP 语义在响应后关闭连接；Node 19+ 默认 keep-alive 会复用已关闭的
        // socket，表现为 "socket hang up"。这里禁用连接复用，保证一请求一连接。
        agent: false,
      },
      (res) => {
        let raw = '';
        let received = 0;
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
          received += Buffer.byteLength(chunk);
        });
        const declared = Number(res.headers['content-length'] ?? 0);
        res.on('end', () => {
          finish({
            status: res.statusCode,
            headers: res.headers,
            raw,
            problem:
              declared && declared !== received
                ? `响应体被截断：声明 ${declared} 字节，实际收到 ${received} 字节`
                : null,
          });
        });
        // 关键：连接被提前关闭时 res 会报 aborted，必须显式收尾，否则整个脚本会静默退出。
        res.on('aborted', () => {
          finish({
            status: res.statusCode,
            headers: res.headers,
            raw,
            problem: `连接在响应完成前被关闭：声明 ${declared} 字节，实际收到 ${received} 字节`,
          });
        });
        res.on('error', (error) => {
          finish({ status: res.statusCode, headers: res.headers, raw, problem: `响应错误：${error.message}` });
        });
      },
    );
    req.on('error', (error) => finish({ status: 0, headers: {}, raw: '', problem: `请求失败：${error.message}` }));
    req.setTimeout(10000, () => {
      finish({ status: 0, headers: {}, raw: '', problem: '请求超时（10 秒）' });
      req.destroy();
    });
    req.write(data);
    req.end();
  });
}

async function main() {
  const { path: discPath, info } = readDiscovery();
  console.log(`发现文件: ${discPath}`);
  console.log(`服务: ${info.service}  版本: ${info.pluginVersion}  地址: ${info.url}\n`);

  const token = resolveToken();
  console.log(token ? '凭据: 已从本地读取（不打印）\n' : '凭据: 未提供（预期被拒 401）\n');

  let sessionId;
  const call = async (label, body) => {
    log('>>>', `${label} ${JSON.stringify(body)}`);
    const res = await post(info.url, body, token, sessionId);
    if (res.status) sessionId = res.headers['mcp-session-id'] ?? sessionId;
    log('<<<', `HTTP ${res.status} ${res.headers['content-type'] ?? ''} ${res.raw}`);
    if (res.problem) log('!!!', res.problem);
    return res;
  };

  const init = await call('initialize', {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'pe-smoke', version: '0.0.1' },
    },
  });
  if (init.status === 401) {
    log('===', '服务按预期拒绝未授权请求；携带配对凭据后可继续握手');
    return finish();
  }

  const list = await call('tools/list', { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const tools = parseToolResult(list)?.result?.tools ?? [];
  console.log(`\n工具数量: ${tools.length}`);
  for (const tool of tools) console.log(`  - ${tool.name}`);

  // 找两个真实条目来测只读工具。
  const search = await call('tools/call search_items', {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'search_items', arguments: { text: null, limit: 2 } },
  });
  const refs = extractItems(search);
  console.log(`\n取到条目: ${refs.length} 个${refs.length ? `（${refs.map((r) => r.itemKey).join(', ')}）` : ''}`);

  if (refs.length) {
    await call('tools/call get_note', {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'get_note', arguments: { items: refs } },
    });
    await call('tools/call get_keywords', {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'get_keywords', arguments: { items: refs } },
    });
  }

  await call('tools/call get_capabilities', {
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'get_capabilities', arguments: {} },
  });
  finish();
}

/** tools/list 的原始响应里取出 result。 */
function parseToolResult(res) {
  const idx = res.raw.indexOf('{"jsonrpc"');
  if (idx < 0) return null;
  try {
    return JSON.parse(res.raw.slice(idx));
  } catch {
    return null;
  }
}

/** tools/call 返回的 envelope：structuredContent 或 content[0].text 里的 JSON。 */
function parseEnvelope(res) {
  const body = parseToolResult(res);
  const result = body?.result;
  if (!result) return null;
  if (result.structuredContent) return result.structuredContent;
  const text = result.content?.[0]?.text;
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function extractItems(res) {
  const envelope = parseEnvelope(res);
  const items = envelope?.value?.items ?? envelope?.value ?? [];
  if (!Array.isArray(items)) return [];
  return items
    .filter((entry) => entry && typeof entry.itemKey === 'string')
    .map((entry) => ({ libraryId: entry.libraryId, itemKey: entry.itemKey }));
}

function finish() {
  mkdirSync(join(root, 'work'), { recursive: true });
  writeFileSync(logPath, lines.join('\n') + '\n', 'utf8');
  console.log(`\n日志已写入: ${logPath}`);
}

main().catch((error) => {
  console.error(`冒烟测试失败: ${error.message}`);
  process.exitCode = 1;
});
