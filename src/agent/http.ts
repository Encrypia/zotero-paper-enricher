import type { AgentClientIdentity, AgentPermission } from '../contracts/agent.js';
import type { JobLogger } from '../contracts/logging.js';
import { AGENT_SERVICE_ID } from './discovery.js';
import { agentError, toAgentError } from './errors.js';
import { handleAgentRpc, jsonRpcErrorPayload, MCP_PROTOCOL_VERSION, SUPPORTED_MCP_PROTOCOL_VERSIONS, type AgentSessionStore } from './rpc.js';
import type { AgentRateLimitConfig, AgentRuntime } from './types.js';

/**
 * 本机 HTTP 传输（可注入、无真实端口）。
 *
 * 安全边界（缺一不可）：
 * 1. 只接受回环 Host（`127.0.0.1` / `localhost` / `[::1]`），可选校验端口；
 * 2. 浏览器来源的 `Origin` 必须在允许清单内，否则拒绝——**"来自 localhost"不是授权**；
 * 3. 必须携带配对后签发的 Bearer 凭据，鉴权不依赖来源地址；
 * 4. 限制请求体大小与速率；
 * 5. 只提供 POST（JSON-RPC / MCP），不提供服务端主动推送的 SSE 通道（GET 返回 405）。
 *
 * 传输适配器（Zotero 的 nsIServerSocket 或测试的内存实现）只负责把请求交给本 handler。
 */

export interface AgentHttpRequest {
  method: string;
  /** 含查询串的路径；本服务忽略查询串。 */
  path: string;
  /** 头部名统一小写。 */
  headers: Record<string, string>;
  body: string | null;
  /** 仅用于日志，不得作为授权依据。 */
  remoteAddress?: string | null;
}

export interface AgentHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** 请求体默认上限：1 MiB。补缺请求只有标识与选项，不需要更大。 */
export const AGENT_MAX_BODY_BYTES = 1024 * 1024;

export interface AgentHttpSecurityOptions {
  /** 允许的浏览器来源；默认空，即拒绝一切带 Origin 的请求。 */
  allowedOrigins?: readonly string[];
  allowedHostnames?: readonly string[];
  /** 已知监听端口时校验 Host 端口。 */
  expectedPort?: number | null;
  maxBodyBytes?: number;
  rateLimit?: AgentRateLimitConfig;
}

export interface TokenBucket {
  take(key: string): { ok: boolean; retryAfterMs: number };
}

/** 令牌桶限速：按 clientId 或来源键计数，供 HTTP 层使用。 */
export function createTokenBucket(options: {
  requestsPerMinute: number;
  burst: number;
  now(): string;
}): TokenBucket {
  const capacity = Math.max(1, options.burst);
  const refillPerMs = Math.max(0, options.requestsPerMinute) / 60_000;
  const buckets = new Map<string, { tokens: number; at: number }>();

  return {
    take(key) {
      const at = Date.parse(options.now());
      const bucket = buckets.get(key) ?? { tokens: capacity, at };
      const elapsed = Math.max(0, at - bucket.at);
      const tokens = Math.min(capacity, bucket.tokens + elapsed * refillPerMs);
      if (tokens < 1) {
        buckets.set(key, { tokens, at });
        const retryAfterMs = refillPerMs > 0 ? Math.ceil((1 - tokens) / refillPerMs) : 60_000;
        return { ok: false, retryAfterMs };
      }
      buckets.set(key, { tokens: tokens - 1, at });
      return { ok: true, retryAfterMs: 0 };
    },
  };
}

const DEFAULT_ALLOWED_HOSTNAMES = ['127.0.0.1', 'localhost', '[::1]', '::1'];

function headerMap(headers: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) result[key.toLowerCase()] = value;
  return result;
}

function jsonResponse(status: number, payload: unknown, extra: Record<string, string> = {}): AgentHttpResponse {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...extra },
    body: JSON.stringify(payload),
  };
}

function errorResponse(
  status: number,
  message: string,
  code: Parameters<typeof agentError>[0],
  details: Record<string, unknown> | null = null,
  extra: Record<string, string> = {},
): AgentHttpResponse {
  return jsonResponse(status, jsonRpcErrorPayload(null, agentError(code, message, { details })), extra);
}

interface ParsedHost {
  hostname: string;
  port: number | null;
}

function parseHost(value: string): ParsedHost | null {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    if (end < 0) return null;
    const hostname = trimmed.slice(0, end + 1);
    const rest = trimmed.slice(end + 1);
    if (!rest) return { hostname, port: null };
    if (!rest.startsWith(':')) return null;
    const port = Number(rest.slice(1));
    return Number.isInteger(port) ? { hostname, port } : null;
  }
  const parts = trimmed.split(':');
  if (parts.length === 1) return { hostname: parts[0] ?? '', port: null };
  if (parts.length !== 2) return null;
  const port = Number(parts[1]);
  if (!Number.isInteger(port)) return null;
  return { hostname: parts[0] ?? '', port };
}

export interface AgentHttpHandlerOptions {
  runtime: AgentRuntime;
  sessions: AgentSessionStore;
  logger: JobLogger;
  now(): string;
  security?: AgentHttpSecurityOptions;
  /**
   * 自助配对（可选）。
   *
   * 提供后开放 `POST /pair`：客户端不必先拿到密钥，而是请求本机用户确认。
   * 由 12 决定弹确认框还是按设置直接放行；13 只负责路由、限流与响应形状。
   */
  pairingDecider?: AgentPairingDecider;
}

/** 申请配对时带上的信息，仅用于展示与审计。 */
export interface AgentPairingRequest {
  /** 客户端自报名称，不可作为认证依据。 */
  clientName: string | null;
  remoteAddress: string | null;
  requestedAt: string;
}

export type AgentPairingOutcome =
  | { granted: true; clientId: string; token: string; permissions: AgentPermission[] }
  | { granted: false; reason: string };

export type AgentPairingDecider = (request: AgentPairingRequest) => Promise<AgentPairingOutcome>;

export type AgentHttpHandler = (request: AgentHttpRequest) => Promise<AgentHttpResponse>;

export function createAgentHttpHandler(options: AgentHttpHandlerOptions): AgentHttpHandler {
  const security = options.security ?? {};
  const allowedHostnames = (security.allowedHostnames ?? DEFAULT_ALLOWED_HOSTNAMES).map((entry) =>
    entry.toLowerCase(),
  );
  const allowedOrigins = new Set(security.allowedOrigins ?? []);
  const maxBodyBytes = security.maxBodyBytes ?? AGENT_MAX_BODY_BYTES;
  const expectedPort = security.expectedPort ?? null;
  const limiter = createTokenBucket({
    requestsPerMinute: security.rateLimit?.requestsPerMinute ?? 120,
    burst: security.rateLimit?.burst ?? 30,
    now: options.now,
  });
  const { runtime } = options;

  return async (request: AgentHttpRequest): Promise<AgentHttpResponse> => {
    const headers = headerMap(request.headers ?? {});
    const path = (request.path ?? '/').split('?')[0] ?? '/';

    const host = parseHost(headers.host ?? '');
    if (!host || !allowedHostnames.includes(host.hostname)) {
      return errorResponse(403, 'Host 头缺失或不是回环地址，已拒绝', 'unauthorized');
    }
    if (expectedPort !== null && host.port !== null && host.port !== expectedPort) {
      return errorResponse(403, 'Host 端口与监听端口不一致，已拒绝', 'unauthorized');
    }

    const origin = headers.origin;
    if (origin !== undefined) {
      if (!origin || origin === 'null' || !allowedOrigins.has(origin)) {
        return errorResponse(
          403,
          '不接受该网页来源（Origin）的请求；本地网页需由用户显式加入允许清单',
          'unauthorized',
          { origin },
        );
      }
    }

    if (path === '/health') {
      if (request.method.toUpperCase() !== 'GET') {
        return errorResponse(405, '/health 只支持 GET', 'invalid_request');
      }
      return jsonResponse(200, {
        service: AGENT_SERVICE_ID,
        ok: true,
        pluginVersion: runtime.config.pluginVersion,
        protocolVersion: runtime.config.protocolVersion,
        mcpProtocolVersion: MCP_PROTOCOL_VERSION,
      });
    }

    if (path === '/pair') {
      if (request.method.toUpperCase() !== 'POST') {
        return errorResponse(405, '/pair 只支持 POST', 'invalid_request');
      }
      if (!options.pairingDecider) {
        return errorResponse(404, '本服务未开放自助配对，请在 Zotero 里生成配对码', 'not_found', { path });
      }
      const pairContentType = headers['content-type'] ?? '';
      if (!pairContentType.toLowerCase().startsWith('application/json')) {
        return errorResponse(415, 'Content-Type 必须是 application/json', 'invalid_request');
      }
      const pairBody = request.body ?? '';
      if (pairBody.length > 4096) {
        return errorResponse(413, '配对请求体过大', 'invalid_request', { limitBytes: 4096 });
      }
      // 自助配对没有 clientId 可用，按来源地址限流，避免被本机程序反复骚扰用户。
      const pairLimited = limiter.take(`pair:${request.remoteAddress ?? 'unknown'}`);
      if (!pairLimited.ok) {
        return errorResponse(
          429,
          '配对请求过于频繁，请稍后再试',
          'rate_limited',
          { retryAfterMs: pairLimited.retryAfterMs },
          { 'retry-after': String(Math.ceil(pairLimited.retryAfterMs / 1000)) },
        );
      }
      let clientName: string | null = null;
      if (pairBody.trim()) {
        try {
          const parsed = JSON.parse(pairBody) as { clientName?: unknown };
          if (typeof parsed?.clientName === 'string') clientName = parsed.clientName.slice(0, 80);
        } catch {
          return errorResponse(400, '配对请求体不是合法 JSON', 'invalid_request');
        }
      }
      let outcome: AgentPairingOutcome;
      try {
        outcome = await options.pairingDecider({
          clientName,
          remoteAddress: request.remoteAddress ?? null,
          requestedAt: options.now(),
        });
      } catch (error) {
        options.logger.error('自助配对异常', { reason: toAgentError(error).message });
        return errorResponse(500, '配对处理失败', 'internal');
      }
      if (!outcome.granted) {
        return errorResponse(403, outcome.reason || '用户拒绝了配对请求', 'unauthorized');
      }
      options.logger.info('自助配对已签发凭据', { clientId: outcome.clientId });
      return jsonResponse(200, {
        service: AGENT_SERVICE_ID,
        ok: true,
        clientId: outcome.clientId,
        // 与界面配对一致：凭据只在此处返回一次，服务端只保存其哈希。
        token: outcome.token,
        permissions: outcome.permissions,
        pluginVersion: runtime.config.pluginVersion,
        protocolVersion: runtime.config.protocolVersion,
        contractsVersion: runtime.config.contractsVersion,
        instanceId: runtime.config.instanceId,
      });
    }

    if (path !== '/mcp' && path !== '/rpc') {
      return errorResponse(404, `未知路径 ${path}`, 'not_found', { path });
    }

    const method = request.method.toUpperCase();
    if (method === 'DELETE') {
      const sessionId = headers['mcp-session-id'];
      if (sessionId) options.sessions.remove(sessionId);
      return { status: 204, headers: {}, body: '' };
    }
    if (method !== 'POST') {
      return errorResponse(
        405,
        method === 'GET'
          ? '本服务不提供服务端主动推送的 SSE 通道；请使用 POST /mcp'
          : `不支持的方法 ${method}`,
        'invalid_request',
        { method },
      );
    }

    const contentType = headers['content-type'] ?? '';
    if (!contentType.toLowerCase().startsWith('application/json')) {
      return errorResponse(415, 'Content-Type 必须是 application/json', 'invalid_request');
    }

    const contentLength = Number(headers['content-length'] ?? '0');
    if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
      return errorResponse(413, `请求体超过 ${maxBodyBytes} 字节上限`, 'invalid_request', {
        limitBytes: maxBodyBytes,
      });
    }
    const rawBody = request.body ?? '';
    if (rawBody.length > maxBodyBytes) {
      return errorResponse(413, `请求体超过 ${maxBodyBytes} 字节上限`, 'invalid_request', {
        limitBytes: maxBodyBytes,
      });
    }

    const authorization = headers.authorization ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    const token = match?.[1]?.trim() ?? null;
    let client: AgentClientIdentity | null = null;
    try {
      client = token ? await runtime.auth.authenticate(token) : null;
    } catch (error) {
      options.logger.error('凭据校验异常', { reason: toAgentError(error).message });
      client = null;
    }
    if (!client) {
      return errorResponse(
        401,
        token ? '凭据无效或已撤销，请重新配对' : '缺少 Bearer 凭据；来自 localhost 不代表已授权',
        'unauthenticated',
        null,
        { 'www-authenticate': 'Bearer realm="zotero-paper-enricher"' },
      );
    }

    const limited = limiter.take(client.clientId);
    if (!limited.ok) {
      return errorResponse(
        429,
        '请求过于频繁，请稍后再试',
        'rate_limited',
        { retryAfterMs: limited.retryAfterMs },
        { 'retry-after': String(Math.ceil(limited.retryAfterMs / 1000)) },
      );
    }

    const sessionHeader = headers['mcp-session-id'] ?? null;
    if (sessionHeader && !options.sessions.isValid(sessionHeader, client.clientId)) {
      return errorResponse(404, 'MCP 会话不存在或已过期，请重新 initialize', 'unauthenticated', null, {
        'mcp-session-id': '',
      });
    }
    if (sessionHeader) options.sessions.touch(sessionHeader);

    const protocolHeader = headers['mcp-protocol-version'];
    if (protocolHeader && !SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(protocolHeader)) {
      return errorResponse(
        400,
        `不支持的 MCP 协议版本 ${protocolHeader}`,
        'protocol_mismatch',
        { requested: protocolHeader, supported: SUPPORTED_MCP_PROTOCOL_VERSIONS },
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return jsonResponse(
        400,
        {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32700,
            message: 'JSON 解析失败',
            data: agentError('invalid_request', 'JSON 解析失败'),
          },
        },
      );
    }

    try {
      const outcome = await handleAgentRpc(
        {
          surface: runtime.surface,
          client,
          limits: runtime.config.limits,
          instanceId: runtime.config.instanceId,
          pluginVersion: runtime.config.pluginVersion,
          protocolVersion: runtime.config.protocolVersion,
          contractsVersion: runtime.config.contractsVersion,
          logger: options.logger,
          now: options.now,
          createContext: (jobId, signal) => runtime.createContext(jobId, signal),
          sessions: options.sessions,
        },
        parsed,
        sessionHeader,
      );
      const responseHeaders: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
      if (outcome.sessionId) responseHeaders['mcp-session-id'] = outcome.sessionId;
      if (outcome.status === 202 || outcome.body === null) {
        return { status: outcome.status === 202 ? 202 : 204, headers: responseHeaders, body: '' };
      }
      return { status: outcome.status, headers: responseHeaders, body: outcome.body };
    } catch (error) {
      const agentFailure = toAgentError(error);
      options.logger.error('Agent HTTP 处理异常', { path });
      return jsonResponse(500, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603, message: agentFailure.message, data: agentFailure },
      });
    }
  };
}
