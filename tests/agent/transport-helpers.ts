import { createNullLogger } from '../../src/contracts/logging.js';
import { createAgentHttpHandler } from '../../src/agent/http.js';
import type { AgentHttpRequest, AgentHttpResponse, AgentHttpSecurityOptions } from '../../src/agent/http.js';
import { createAgentSessionStore, handleAgentRpc } from '../../src/agent/rpc.js';
import type { AgentRpcOptions, AgentRpcOutcome, AgentSessionStore } from '../../src/agent/rpc.js';
import type { Harness } from './fakes.js';

/** 传输层测试夹具：JSON-RPC 直接调用与内存 HTTP handler（不真开端口）。 */

export interface RpcHarness {
  call(value: unknown, sessionId?: string | null): Promise<AgentRpcOutcome>;
  sessions: AgentSessionStore;
  options: AgentRpcOptions;
}

export function createRpcHarness(
  harness: Harness,
  client: AgentRpcOptions['client'] = null,
): RpcHarness {
  const sessions = createAgentSessionStore({ now: () => harness.clock.now() });
  const options: AgentRpcOptions = {
    surface: harness.surface,
    client,
    limits: harness.runtime.config.limits,
    instanceId: harness.runtime.config.instanceId,
    pluginVersion: harness.runtime.config.pluginVersion,
    protocolVersion: harness.runtime.config.protocolVersion,
    contractsVersion: harness.runtime.config.contractsVersion,
    logger: createNullLogger(),
    now: () => harness.clock.now(),
    createContext: (jobId, signal) => harness.runtime.createContext(jobId, signal),
    sessions,
  };
  return {
    options,
    sessions,
    call: (value, sessionId = null) => handleAgentRpc(options, value, sessionId),
  };
}

export interface HttpHarness {
  handle(request: AgentHttpRequest): Promise<AgentHttpResponse>;
  post(
    token: string | null,
    payload: unknown,
    headers?: Record<string, string>,
  ): Promise<AgentHttpResponse>;
  get(path: string, headers?: Record<string, string>): Promise<AgentHttpResponse>;
  sessions: AgentSessionStore;
  port: number;
}

export interface HttpHarnessOptions {
  port?: number;
  allowedOrigins?: string[];
  maxBodyBytes?: number;
  requestsPerMinute?: number;
  burst?: number;
  /** 提供后开放 POST /pair（自助配对）。 */
  pairingDecider?: import('../../src/agent/http.js').AgentPairingDecider;
}

export function createHttpHarness(harness: Harness, options: HttpHarnessOptions = {}): HttpHarness {
  const port = options.port ?? 7788;
  const sessions = createAgentSessionStore({ now: () => harness.clock.now() });
  const security: AgentHttpSecurityOptions = {
    expectedPort: port,
    allowedOrigins: options.allowedOrigins ?? [],
    maxBodyBytes: options.maxBodyBytes,
    rateLimit: {
      requestsPerMinute: options.requestsPerMinute ?? 600,
      burst: options.burst ?? 100,
    },
  };
  const handler = createAgentHttpHandler({
    runtime: harness.runtime,
    sessions,
    logger: createNullLogger(),
    now: () => harness.clock.now(),
    security,
    ...(options.pairingDecider ? { pairingDecider: options.pairingDecider } : {}),
  });

  const baseHeaders = (token: string | null): Record<string, string> => ({
    host: `127.0.0.1:${port}`,
    'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  });

  return {
    port,
    sessions,
    handle: handler,
    post(token, payload, headers = {}) {
      return handler({
        method: 'POST',
        path: '/mcp',
        headers: { ...baseHeaders(token), ...headers },
        body: typeof payload === 'string' ? payload : JSON.stringify(payload),
      });
    },
    get(path, headers = {}) {
      return handler({
        method: 'GET',
        path,
        headers: { ...baseHeaders(null), ...headers },
        body: null,
      });
    },
  };
}

export interface JsonRpcBody {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data: { code: string; message: string; retryable: boolean; details: Record<string, unknown> | null } };
}

export function bodyOf(response: AgentHttpResponse): JsonRpcBody {
  return JSON.parse(response.body) as JsonRpcBody;
}
