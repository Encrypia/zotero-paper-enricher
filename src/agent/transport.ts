import type { AgentHttpHandler, AgentHttpRequest, AgentHttpResponse } from './http.js';

/**
 * 传输适配器抽象。
 *
 * 13 只定义"请求进、响应出"的边界；真实监听（Zotero 的 `nsIServerSocket`）由 12 实现。
 * 内存适配器用于离线测试，证明协议层不依赖真实端口。
 */
export interface AgentTransport {
  /** 真实监听端口；内存实现为 0。 */
  readonly port: number;
  /** 注入请求处理器；必须在处理请求前调用。 */
  start(handler: AgentHttpHandler): void;
  stop(): void;
  isListening(): boolean;
}

export interface MemoryTransport extends AgentTransport {
  request(request: AgentHttpRequest): Promise<AgentHttpResponse>;
}

export interface MemoryTransportOptions {
  /** 模拟的监听端口，仅用于 Host 校验测试。 */
  port?: number;
}

export function createMemoryTransport(options: MemoryTransportOptions = {}): MemoryTransport {
  const port = options.port ?? 0;
  let handler: AgentHttpHandler | null = null;
  let listening = false;

  return {
    port,
    start(next) {
      handler = next;
      listening = true;
    },
    stop() {
      handler = null;
      listening = false;
    },
    isListening() {
      return listening;
    },
    async request(request) {
      if (!handler || !listening) {
        return {
          status: 503,
          headers: { 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32000, message: '传输未启动', data: { code: 'not_ready', message: '传输未启动' } },
          }),
        };
      }
      return handler(request);
    },
  };
}
