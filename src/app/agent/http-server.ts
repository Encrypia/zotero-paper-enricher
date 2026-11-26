import type { JobLogger } from '../../contracts/logging.js';
import {
  AGENT_MAX_BODY_BYTES,
  createAgentHttpHandler,
  createAgentSessionStore,
  createDiscoveryInfo,
  discoveryFilePath,
  serializeDiscoveryInfo,
  type AgentDiscoveryWriter,
  type AgentHttpHandler,
  type AgentHttpRequest,
  type AgentHttpResponse,
  type AgentRuntime,
} from '../../agent/index.js';
import { MCP_PROTOCOL_VERSION } from '../../agent/index.js';
import type { AgentConnection, AgentSocket, AgentSocketFactory } from '../adapters/agent-socket.js';

export interface AgentEndpointSettings {
  enabled: boolean;
  allowedOrigins: string[];
  maxBodyBytes?: number;
  rateLimit?: { requestsPerMinute: number; burst: number };
}

export interface AgentEndpointOptions {
  runtime: AgentRuntime;
  socketFactory: AgentSocketFactory | null;
  discoveryWriter: AgentDiscoveryWriter;
  /** 插件数据目录（发现文件写在这里）。 */
  discoveryDirectory: string;
  logger: JobLogger;
  now: () => string;
  pluginVersion: string;
  settings: AgentEndpointSettings;
  /** 单次连接读取超时；默认 5 秒。 */
  readTimeoutMs?: number;
  /** 请求头上限；默认 16 KiB。 */
  maxHeaderBytes?: number;
  /** 注入的等待函数（Zotero 的 subscript scope 可能没有 setTimeout）。 */
  delay?: (ms: number) => Promise<void>;
  /** 连接级诊断；由 12 写入插件数据目录，用于定位"连接被断开"这类不可见故障。 */
  diag?: (message: string) => void;
  /** 自助配对决策器；提供后开放 POST /pair。 */
  pairingDecider?: import('../../agent/index.js').AgentPairingDecider;
}

export interface AgentEndpointStatus {
  running: boolean;
  port: number | null;
  url: string | null;
  discoveryPath: string | null;
  /** 未运行时的原因（可展示，不含堆栈）。 */
  reason: string | null;
}

export interface AgentEndpoint {
  start(): Promise<AgentEndpointStatus>;
  stop(): Promise<void>;
  status(): AgentEndpointStatus;
  /** 直接处理一次请求（测试与排障用；不经过 socket）。 */
  handle(request: AgentHttpRequest): Promise<AgentHttpResponse>;
  /** 当前活跃连接数（测试断言 stop 清理用）。 */
  connectionCount(): number;
}

interface ParsedHttpRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string | null;
}

type ReadOutcome =
  | { kind: 'request'; request: ParsedHttpRequest }
  | { kind: 'too_large' | 'malformed' | 'timeout' | 'closed' };

function splitHeaders(text: string): { head: string; rest: string } | null {
  const index = text.indexOf('\r\n\r\n');
  if (index >= 0) return { head: text.slice(0, index), rest: text.slice(index + 4) };
  const lf = text.indexOf('\n\n');
  if (lf >= 0) return { head: text.slice(0, lf), rest: text.slice(lf + 2) };
  return null;
}

/** 解析 HTTP/1.1 请求（只支持本服务用到的部分）。 */
/** 响应正文摘要：截断 + 脱敏，仅用于诊断日志。 */
function responseSummary(body: string | undefined): string {
  const raw = typeof body === 'string' ? body : '';
  if (!raw.trim()) return '';
  const redacted = raw
    .replace(/("(?:key|token|password|secret|credential|authorization|apiKey)[^"]*"\s*:\s*)("[^"]*"|[^,}]+)/gi, '$1"***"')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/g, '$1***');
  const clipped = redacted.length > 800 ? `${redacted.slice(0, 800)}…` : redacted;
  return ` body=${clipped}`;
}

export function parseHttpRequest(text: string): ParsedHttpRequest | null {
  const parts = splitHeaders(text);
  if (!parts) return null;
  const lines = parts.head.split(/\r?\n/);
  const requestLine = lines.shift() ?? '';
  const match = /^([A-Z]+)\s+(\S+)\s+HTTP\/1\.[01]$/i.exec(requestLine.trim());
  if (!match) return null;
  const headers: Record<string, string> = {};
  for (const line of lines) {
    if (!line.trim()) continue;
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    headers[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
  }
  return { method: (match[1] ?? '').toUpperCase(), path: match[2] ?? '/', headers, body: parts.rest.length ? parts.rest : null };
}

function statusText(status: number): string {
  switch (status) {
    case 200:
      return 'OK';
    case 202:
      return 'Accepted';
    case 204:
      return 'No Content';
    case 400:
      return 'Bad Request';
    case 401:
      return 'Unauthorized';
    case 403:
      return 'Forbidden';
    case 404:
      return 'Not Found';
    case 405:
      return 'Method Not Allowed';
    case 413:
      return 'Payload Too Large';
    case 429:
      return 'Too Many Requests';
    case 500:
      return 'Internal Server Error';
    default:
      return 'Response';
  }
}

function utf8Length(text: string): number {
  // Gecko 与 Node 都有 TextEncoder；不用 Buffer（Zotero 里没有）。
  return new TextEncoder().encode(text).length;
}

function responseToWire(response: AgentHttpResponse): string {
  const headers: Record<string, string> = {
    ...response.headers,
    'content-length': String(utf8Length(response.body)),
    connection: 'close',
  };
  const lines = [`HTTP/1.1 ${response.status} ${statusText(response.status)}`];
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
  return `${lines.join('\r\n')}\r\n\r\n${response.body}`;
}

function failureResponse(status: number, message: string): AgentHttpResponse {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message, data: null } }),
  };
}

/**
 * 本机 Agent 端点。
 *
 * - 只绑定回环地址与随机端口（`port: 0`），不写死 8080，也不与 Zotero 的 23119 混淆；
 * - 端口确定后把 `expectedPort` 交给 13 的 HTTP handler 做 Host 校验；
 * - 启动时写发现文件，停止时删除；
 * - 请求体按 `AGENT_MAX_BODY_BYTES` 截断并返回 413，不读取超大内容。
 */
export function createAgentEndpoint(options: AgentEndpointOptions): AgentEndpoint {
  const logger = options.logger;
  const now = options.now;
  const readTimeoutMs = options.readTimeoutMs ?? 5_000;
  const maxHeaderBytes = options.maxHeaderBytes ?? 16 * 1024;
  const maxBodyBytes = options.settings.maxBodyBytes ?? AGENT_MAX_BODY_BYTES;
  const delay =
    options.delay ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const timer = (globalThis as { setTimeout?: (handler: () => void, timeout: number) => unknown }).setTimeout;
        if (typeof timer === 'function') timer(resolve, ms);
        else resolve();
      }));
  const sessions = createAgentSessionStore({ now });
  const connections = new Set<AgentConnection>();

  let socket: AgentSocket | null = null;
  let handler: AgentHttpHandler | null = null;
  let status: AgentEndpointStatus = {
    running: false,
    port: null,
    url: null,
    discoveryPath: null,
    reason: '尚未启动',
  };

  const readRequest = async (connection: AgentConnection): Promise<ReadOutcome> => {
    const deadline = Date.now() + readTimeoutMs;
    let buffer = '';
    let expectedBody = 0;
    let headersDone = false;
    for (;;) {
      const chunk = await connection.read();
      if (chunk === null) return { kind: 'closed' };
      if (chunk) buffer += chunk;
      const parts = splitHeaders(buffer);
      if (!headersDone && parts) {
        headersDone = true;
        const headerLength = buffer.length - parts.rest.length;
        if (headerLength > maxHeaderBytes) return { kind: 'too_large' };
        const parsed = parseHttpRequest(buffer);
        if (!parsed) return { kind: 'malformed' };
        const rawLength = parsed.headers['content-length'];
        expectedBody = rawLength ? Number(rawLength) : 0;
        if (!Number.isFinite(expectedBody) || expectedBody < 0) return { kind: 'malformed' };
        if (expectedBody > maxBodyBytes) return { kind: 'too_large' };
      } else if (!headersDone && buffer.length > maxHeaderBytes) {
        return { kind: 'too_large' };
      }
      if (parts) {
        const parsed = parseHttpRequest(buffer);
        if (!parsed) return { kind: 'malformed' };
        if (parts.rest.length >= expectedBody) {
          return {
            kind: 'request',
            request: {
              ...parsed,
              body: expectedBody > 0 ? parts.rest.slice(0, expectedBody) : null,
            },
          };
        }
      }
      if (Date.now() > deadline) return { kind: 'timeout' };
      if (!chunk) await delay(1);
    }
  };

  const serveConnection = async (connection: AgentConnection, remoteAddress: string | null): Promise<void> => {
    connections.add(connection);
    options.diag?.(`连接已接受 ${remoteAddress ?? '?'}`);
    try {
      const outcome = await readRequest(connection);
      options.diag?.(`读取结束 kind=${outcome.kind}`);
      if (outcome.kind !== 'request') {
        const statusCode = outcome.kind === 'too_large' ? 413 : 400;
        const message =
          outcome.kind === 'closed'
            ? '连接已关闭'
            : outcome.kind === 'timeout'
              ? '读取请求超时'
              : outcome.kind === 'too_large'
                ? '请求过大（超出上限）'
                : '请求格式无法解析';
        connection.write(responseToWire(failureResponse(statusCode, message)));
        return;
      }
      if (!handler) {
        connection.write(responseToWire(failureResponse(500, '服务尚未就绪')));
        return;
      }
      const response = await handler({ ...outcome.request, remoteAddress });
      const wire = responseToWire(response);
      options.diag?.(`写入响应 status=${response.status} bytes=${utf8Length(response.body)}${responseSummary(response.body)}`);
      connection.write(wire);
    } catch (error) {
      logger.warn('处理 Agent 请求失败', {
        error: error instanceof Error ? error.message : String(error),
      });
      try {
        connection.write(responseToWire(failureResponse(500, '服务内部错误')));
      } catch {
        // 写失败说明连接已不可用。
      }
    } finally {
      connections.delete(connection);
      connection.close();
    }
  };

  return {
    async start() {
      if (status.running) return status;
      if (!options.settings.enabled) {
        status = { ...status, running: false, reason: '设置里已关闭 Agent 接入' };
        return status;
      }
      if (!options.socketFactory) {
        status = { ...status, running: false, reason: 'nsIServerSocket 不可用（非 Zotero 环境？）' };
        logger.warn('无法启动 Agent 端点：缺少 nsIServerSocket');
        return status;
      }

      try {
        socket = options.socketFactory.bind({ port: 0, loopbackOnly: true });
        const port = socket.port;
        handler = createAgentHttpHandler({
          runtime: options.runtime,
          sessions,
          logger,
          now,
          security: {
            allowedOrigins: options.settings.allowedOrigins,
            expectedPort: port,
            maxBodyBytes,
            rateLimit: options.settings.rateLimit,
          },
          pairingDecider: options.pairingDecider,
        });
        socket.listen({
          onConnection(connection, remoteAddress) {
            void serveConnection(connection, remoteAddress);
          },
        });
        const discoveryPath = discoveryFilePath(options.discoveryDirectory);
        const info = createDiscoveryInfo({
          port,
          instanceId: options.runtime.config.instanceId,
          pluginVersion: options.pluginVersion,
          protocolVersion: options.runtime.config.protocolVersion,
          mcpProtocolVersion: MCP_PROTOCOL_VERSION,
          now: now(),
        });
        await options.discoveryWriter.write(discoveryPath, serializeDiscoveryInfo(info));
        status = { running: true, port, url: info.url, discoveryPath, reason: null };
        logger.info('Agent 端点已启动', { port, discoveryPath });
        return status;
      } catch (error) {
        socket?.close();
        socket = null;
        handler = null;
        status = {
          running: false,
          port: null,
          url: null,
          discoveryPath: null,
          reason: error instanceof Error ? error.message : String(error),
        };
        logger.error('Agent 端点启动失败', { error: status.reason });
        return status;
      }
    },

    async stop() {
      for (const connection of [...connections]) {
        try {
          connection.close();
        } catch {
          // 忽略已关闭连接。
        }
      }
      connections.clear();
      socket?.close();
      socket = null;
      handler = null;
      if (status.discoveryPath) await options.discoveryWriter.remove(status.discoveryPath);
      status = { running: false, port: null, url: null, discoveryPath: null, reason: '已停止' };
      logger.info('Agent 端点已停止');
    },

    status() {
      return status;
    },

    async handle(request) {
      if (!handler) throw new Error('Agent 端点未启动');
      return handler(request);
    },

    connectionCount() {
      return connections.size;
    },
  };
}

/** 供测试使用：把响应报文解析回状态与正文。 */
export function parseHttpResponse(
  wire: string,
): { status: number; headers: Record<string, string>; body: string } | null {
  const parts = splitHeaders(wire);
  if (!parts) return null;
  const lines = parts.head.split(/\r?\n/);
  const requestLine = lines.shift() ?? '';
  const match = /^HTTP\/1\.1\s+(\d{3})\s/.exec(requestLine);
  if (!match) return null;
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    headers[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
  }
  return { status: Number(match[1]), headers, body: parts.rest };
}
