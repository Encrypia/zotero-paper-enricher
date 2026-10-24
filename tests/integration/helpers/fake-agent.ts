/**
 * Agent 端点测试用的 fake socket / 发现文件。
 *
 * 真实实现用 `nsIServerSocket`；这里**不打开任何端口**，只把连接抽象接到内存。
 */
import type {
  AgentConnection,
  AgentConnectionHandler,
  AgentSocket,
  AgentSocketFactory,
} from '../../../src/app/adapters/agent-socket.js';
import type { AgentDiscoveryWriter } from '../../../src/agent/index.js';

export class FakeAgentConnection implements AgentConnection {
  readonly written: string[] = [];
  closed = false;
  constructor(private readonly chunks: string[] = []) {}

  async read(): Promise<string | null> {
    if (this.chunks.length === 0) return null;
    return this.chunks.shift() ?? null;
  }

  write(text: string): void {
    this.written.push(text);
  }

  close(): void {
    this.closed = true;
  }
}

export class FakeAgentSocket implements AgentSocket {
  closed = false;
  handler: AgentConnectionHandler | null = null;
  readonly connections: FakeAgentConnection[] = [];

  constructor(readonly port: number) {}

  listen(handler: AgentConnectionHandler): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
  }

  /** 模拟一次入站连接；返回可断言写回的连接对象。 */
  connect(chunks: string[], remoteAddress = '127.0.0.1'): FakeAgentConnection {
    const connection = new FakeAgentConnection(chunks);
    this.connections.push(connection);
    this.handler?.onConnection(connection, remoteAddress);
    return connection;
  }
}

export interface FakeAgentSocketFactory extends AgentSocketFactory {
  readonly binds: Array<{ port: number; loopbackOnly: boolean }>;
  readonly sockets: FakeAgentSocket[];
  last(): FakeAgentSocket | null;
}

export function createFakeAgentSocketFactory(port = 54321): FakeAgentSocketFactory {
  const binds: Array<{ port: number; loopbackOnly: boolean }> = [];
  const sockets: FakeAgentSocket[] = [];
  return {
    binds,
    sockets,
    last: () => sockets.at(-1) ?? null,
    bind(options) {
      binds.push({ port: options.port, loopbackOnly: options.loopbackOnly });
      const socket = new FakeAgentSocket(port);
      sockets.push(socket);
      return socket;
    },
  };
}

export interface FakeDiscoveryWriter extends AgentDiscoveryWriter {
  readonly files: Map<string, string>;
  readonly removed: string[];
}

export function createFakeDiscoveryWriter(): FakeDiscoveryWriter {
  const files = new Map<string, string>();
  const removed: string[] = [];
  return {
    files,
    removed,
    async write(path, content) {
      files.set(path, content);
    },
    async remove(path) {
      files.delete(path);
      removed.push(path);
    },
  };
}

export interface WireRequestOptions {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string | null;
  host?: string;
}

/** 组装一段合法的 HTTP/1.1 请求报文。 */
export function httpRequestWire(options: WireRequestOptions = {}): string {
  const method = options.method ?? 'POST';
  const requestPath = options.path ?? '/mcp';
  const host = options.host ?? '127.0.0.1:54321';
  const body = options.body ?? null;
  const headers: Record<string, string> = {
    host,
    'content-type': 'application/json',
    ...(options.headers ?? {}),
  };
  if (body !== null) headers['content-length'] = String(new TextEncoder().encode(body).length);
  const lines = [`${method} ${requestPath} HTTP/1.1`];
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
  return `${lines.join('\r\n')}\r\n\r\n${body ?? ''}`;
}

/** 等待 microtask/定时器把连接处理完。 */
export async function flush(rounds = 6): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}
