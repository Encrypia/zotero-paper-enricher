import type { AgentClientIdentity, AgentError, AgentErrorCode } from '../contracts/agent.js';
import type { JobContext } from '../contracts/jobs.js';
import type { JobLogger } from '../contracts/logging.js';
import { AGENT_SERVICE_ID } from './discovery.js';
import {
  AgentRequestError,
  agentError,
  invalidRequest,
  protocolMismatch,
  toAgentError,
  unauthenticated,
} from './errors.js';
import { randomId } from './ids.js';
import type { AgentRuntimeSurface } from './surface.js';
import {
  IMPLEMENTED_TOOL_DEFINITIONS,
  invokeAgentTool,
  toolDefinition,
  type AgentToolEnvelope,
} from './tools.js';
import type { AgentLimits } from './types.js';

/**
 * JSON-RPC 2.0 + MCP 语义层（与 HTTP 传输解耦，便于内存测试）。
 *
 * 方法映射：
 * - `initialize` / `ping` / `tools/list` / `tools/call`：MCP 语义；
 * - 十个工具名可直接作为 JSON-RPC 方法调用（等同 tools/call 的简化形式）。
 *
 * 错误统一为 JSON-RPC error，`data` 里是结构化 `AgentError`（含 code/retryable/details），
 * 不暴露内部堆栈；未知方法返回 -32601，参数错误返回 -32602。
 */

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const SUPPORTED_MCP_PROTOCOL_VERSIONS: readonly string[] = [MCP_PROTOCOL_VERSION];

const RPC_CODE_BY_AGENT: Readonly<Record<AgentErrorCode, number>> = {
  invalid_request: -32602,
  protocol_mismatch: -32000,
  unauthenticated: -32001,
  unauthorized: -32002,
  not_ready: -32003,
  not_found: -32004,
  conflict: -32005,
  rate_limited: -32006,
  internal: -32603,
};

export interface AgentRpcSession {
  sessionId: string;
  clientId: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface AgentSessionStore {
  create(clientId: string): AgentRpcSession;
  isValid(sessionId: string, clientId: string): boolean;
  touch(sessionId: string): void;
  remove(sessionId: string): void;
  size(): number;
}

export function createAgentSessionStore(options: { now(): string; ttlMs?: number }): AgentSessionStore {
  const ttlMs = options.ttlMs ?? 60 * 60_000;
  const sessions = new Map<string, AgentRpcSession>();
  const prune = (): void => {
    const nowMs = Date.parse(options.now());
    for (const [key, session] of sessions) {
      if (nowMs - Date.parse(session.lastSeenAt) > ttlMs) sessions.delete(key);
    }
  };
  return {
    create(clientId) {
      prune();
      const at = options.now();
      const session: AgentRpcSession = {
        sessionId: `sess-${randomId(20)}`,
        clientId,
        createdAt: at,
        lastSeenAt: at,
      };
      sessions.set(session.sessionId, session);
      return session;
    },
    isValid(sessionId, clientId) {
      prune();
      const session = sessions.get(sessionId);
      return Boolean(session && session.clientId === clientId);
    },
    touch(sessionId) {
      const session = sessions.get(sessionId);
      if (session) session.lastSeenAt = options.now();
    },
    remove(sessionId) {
      sessions.delete(sessionId);
    },
    size() {
      return sessions.size;
    },
  };
}

export interface AgentRpcOptions {
  surface: AgentRuntimeSurface;
  client: AgentClientIdentity | null;
  limits: AgentLimits;
  instanceId: string;
  pluginVersion: string;
  protocolVersion: string;
  contractsVersion: string;
  logger: JobLogger;
  now(): string;
  createContext(jobId: string, signal?: AbortSignal): JobContext;
  sessions: AgentSessionStore;
}

export interface AgentRpcOutcome {
  status: number;
  body: string | null;
  sessionId: string | null;
}

interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: string | number | null;
  result: unknown;
}

function successBody(id: string | number | null, result: unknown): string {
  const payload: JsonRpcSuccess = { jsonrpc: '2.0', id, result };
  return JSON.stringify(payload);
}

function failureBody(id: string | number | null, error: AgentError): string {
  return JSON.stringify(jsonRpcErrorPayload(id, error));
}

/** 供 HTTP 传输层复用的错误信封（保持与 JSON-RPC 一致的结构）。 */
export function jsonRpcErrorPayload(
  id: string | number | null,
  error: AgentError,
): {
  jsonrpc: '2.0';
  id: string | number | null;
  error: { code: number; message: string; data: AgentError };
} {
  return {
    jsonrpc: '2.0',
    id,
    error: { code: RPC_CODE_BY_AGENT[error.code] ?? -32603, message: error.message, data: error },
  };
}

export interface ParsedEnvelope {
  method: string;
  id: string | number | null;
  isNotification: boolean;
  params: unknown;
}

export function parseEnvelope(value: unknown): ParsedEnvelope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidRequest('JSON-RPC 请求必须是单个对象（不支持批量数组）');
  }
  const record = value as Record<string, unknown>;
  if (record.jsonrpc !== '2.0') throw invalidRequest('jsonrpc 必须为 "2.0"');
  if (typeof record.method !== 'string' || record.method.trim() === '') {
    throw invalidRequest('method 必须是非空字符串');
  }
  const rawId = record.id;
  if (rawId !== undefined && rawId !== null && typeof rawId !== 'string' && typeof rawId !== 'number') {
    throw invalidRequest('id 必须是字符串、数字或 null');
  }
  if (Array.isArray(record.params)) {
    throw invalidRequest('params 必须是对象（本服务不接受位置参数）');
  }
  return {
    method: record.method,
    id: (rawId ?? null) as string | number | null,
    isNotification: rawId === undefined,
    params: record.params ?? {},
  };
}

function requireClient(client: AgentClientIdentity | null): AgentClientIdentity {
  if (!client) throw unauthenticated();
  return client;
}

function toolEnvelopeResult(envelope: AgentToolEnvelope): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: JSON.stringify(envelope) }],
    structuredContent: envelope,
    isError: envelope.status === 'failed' || envelope.status === 'cancelled',
  };
}

function checkProtocolHeaders(protocolVersion: string): void {
  if (!SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(protocolVersion)) {
    throw protocolMismatch(
      `不支持的 MCP 协议版本 ${protocolVersion}；本服务支持 ${SUPPORTED_MCP_PROTOCOL_VERSIONS.join(', ')}`,
      { requested: protocolVersion, supported: SUPPORTED_MCP_PROTOCOL_VERSIONS },
    );
  }
}

export async function handleAgentRpc(
  options: AgentRpcOptions,
  value: unknown,
  sessionId: string | null,
): Promise<AgentRpcOutcome> {
  let envelope: ParsedEnvelope;
  try {
    envelope = parseEnvelope(value);
  } catch (error) {
    const agentFailure = toAgentError(error);
    return { status: 400, body: failureBody(null, agentFailure), sessionId };
  }

  const id = envelope.id;
  const notification = envelope.isNotification;

  const respond = (result: unknown, nextSession: string | null = sessionId): AgentRpcOutcome => {
    if (notification) return { status: 202, body: null, sessionId: nextSession };
    return { status: 200, body: successBody(id, result), sessionId: nextSession };
  };

  try {
    if (envelope.method === 'initialize') {
      const client = requireClient(options.client);
      const params = (envelope.params ?? {}) as Record<string, unknown>;
      const requested = params.protocolVersion;
      if (typeof requested !== 'string') throw invalidRequest('initialize 需要 protocolVersion');
      checkProtocolHeaders(requested);
      const session = options.sessions.create(client.clientId);
      return respond(
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false }, logging: {} },
          serverInfo: { name: AGENT_SERVICE_ID, version: options.pluginVersion },
          instructions:
            '本服务只提供插件能力面的只读查询与 fill_missing 补缺；默认只授予 read + fill_missing，不支持覆盖、删除、任意代码执行或任意文件读取。',
          agent: {
            protocolVersion: options.protocolVersion,
            contractsVersion: options.contractsVersion,
            instanceId: options.instanceId,
          },
        },
        session.sessionId,
      );
    }

    if (envelope.method === 'ping') {
      requireClient(options.client);
      return respond({});
    }

    if (envelope.method === 'tools/list') {
      requireClient(options.client);
      const tools = IMPLEMENTED_TOOL_DEFINITIONS.map((definition) => ({
        name: definition.name,
        description: definition.description,
        inputSchema: definition.inputSchema,
        annotations: { readOnlyHint: !definition.mutating },
      }));
      return respond({ tools });
    }

    if (envelope.method === 'tools/call') {
      const client = requireClient(options.client);
      const params = (envelope.params ?? {}) as Record<string, unknown>;
      const name = params.name;
      if (typeof name !== 'string' || name.trim() === '') throw invalidRequest('tools/call 需要 name');
      const args = params.arguments ?? {};
      const envelopeResult = await invokeAgentTool(
        {
          surface: options.surface,
          client,
          limits: options.limits,
          jobContext: options.createContext(`rpc-${randomId(10)}`),
        },
        name,
        args,
      );
      return respond(toolEnvelopeResult(envelopeResult));
    }

    if (toolDefinition(envelope.method)) {
      const client = requireClient(options.client);
      const envelopeResult = await invokeAgentTool(
        {
          surface: options.surface,
          client,
          limits: options.limits,
          jobContext: options.createContext(`rpc-${randomId(10)}`),
        },
        envelope.method,
        envelope.params ?? {},
      );
      return respond(envelopeResult);
    }

    const agentFailure = agentError('invalid_request', `未知方法 ${envelope.method}`, {
      details: { method: envelope.method },
    });
    if (notification) return { status: 202, body: null, sessionId };
    return {
      status: 200,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: agentFailure.message, data: agentFailure },
      }),
      sessionId,
    };
  } catch (error) {
    if (error instanceof AgentRequestError) {
      options.logger.warn('Agent 请求被拒绝', {
        method: envelope.method,
        code: error.agentError.code,
      });
      if (notification) return { status: 202, body: null, sessionId };
      const status = error.agentError.code === 'unauthenticated' ? 401 : 200;
      return { status, body: failureBody(id, error.agentError), sessionId };
    }
    const agentFailure = toAgentError(error);
    options.logger.error('Agent 请求处理异常', { method: envelope.method });
    if (notification) return { status: 202, body: null, sessionId };
    return { status: 200, body: failureBody(id, agentFailure), sessionId };
  }
}
