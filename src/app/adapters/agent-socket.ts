import type { AgentDiscoveryWriter } from '../../agent/index.js';
import type { RuntimeZotero } from '../runtime.js';

/**
 * 本机 socket 的最小抽象。
 *
 * 真实绑定用 `nsIServerSocket`（回环 + 随机端口），测试用内存实现；
 * 本模块**不在 Node 环境里打开任何端口**。
 */
export interface AgentConnection {
  /** 返回本次读到的字节；`null` 表示对端已关闭。 */
  read(): Promise<string | null>;
  write(text: string): void;
  close(): void;
}

export interface AgentConnectionHandler {
  onConnection(connection: AgentConnection, remoteAddress: string | null): void;
}

export interface AgentSocket {
  readonly port: number;
  listen(handler: AgentConnectionHandler): void;
  close(): void;
}

export interface AgentSocketFactory {
  bind(options: { port: number; loopbackOnly: boolean; backlog?: number }): AgentSocket;
}

interface GeckoSocketLike {
  init(port: number, loopbackOnly: boolean, backlog: number): void;
  asyncListen(listener: unknown): void;
  close(): void;
  readonly port: number;
}

interface GeckoTransportLike {
  openInputStream(offset: number, maxCount: number, segmentSize: number): GeckoInputLike;
  openOutputStream(offset: number, maxCount: number, segmentSize: number): GeckoOutputLike;
  close(status: number): void;
  isAlive?(): boolean;
}

interface GeckoInputLike {
  available(): number;
  read(count: number): string;
  close(): void;
}

interface GeckoOutputLike {
  write(buffer: string, count: number): void;
  flush?(): void;
  close(): void;
}

interface GeckoClasses {
  createInstance(iface: unknown): unknown;
}

interface GeckoComponents {
  classes: Record<string, GeckoClasses>;
  interfaces: Record<string, unknown>;
}

function geckoComponents(): GeckoComponents | null {
  const scope = globalThis as { Components?: GeckoComponents };
  return scope.Components ?? null;
}

interface GeckoConverterLike {
  writeString(text: string): void;
  flush?(): void;
}

/** UTF-8 字节数；Gecko 与 Node 都有 TextEncoder。 */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** 用 nsIConverterOutputStream 把 JS 字符串按 UTF-8 写入；不可用时返回 null。 */
function createConverter(output: GeckoOutputLike): GeckoConverterLike | null {
  const components = geckoComponents();
  const factory = components?.classes['@mozilla.org/intl/converter-output-stream;1'];
  if (!factory) return null;
  try {
    const stream = factory.createInstance(components.interfaces['nsIConverterOutputStream']) as {
      init(target: unknown, charset: string, bufferSize?: number, replacementChar?: number): void;
      writeString(text: string): void;
      flush?(): void;
    };
    stream.init(output, 'UTF-8', 0, 0);
    return {
      writeString: (text) => stream.writeString(text),
      flush: () => stream.flush?.(),
    };
  } catch {
    return null;
  }
}

class GeckoConnection implements AgentConnection {  private readonly converter: GeckoConverterLike | null;

  constructor(
    private readonly transport: GeckoTransportLike,
    private readonly input: GeckoInputLike,
    private readonly output: GeckoOutputLike,
  ) {
    // 必须用 nsIConverterOutputStream 写字符串：`output.write(text, text.length)`
    // 的计数是字节数，中文按字符数传会**截断响应**（Content-Length 与实际字节不一致，
    // 客户端拿到 IncompleteRead）。转换流负责把 JS 字符串编码成 UTF-8 字节。
    this.converter = createConverter(this.output);
  }

  async read(): Promise<string | null> {
    try {
      const available = this.input.available();
      if (available > 0) return this.input.read(available);
    } catch {
      // 流已关闭或不可读：交给上层按"连接结束"处理。
      return null;
    }
    // 不再用 transport.isAlive() 提前判定关闭：在刚被接受的连接上它可能瞬时为 false，
    // 会把正常请求误判成"连接已关闭"，客户端表现为无响应地断开（实测约 45% 请求）。
    // 对端真正关闭时这里会一直读不到数据，由 readRequest 的读取超时收尾。
    return '';
  }

  write(text: string): void {
    if (this.converter) {
      this.converter.writeString(text);
      this.converter.flush?.();
      // 转换流只保证自身缓冲已写出；底层 socket 流仍需单独 flush，否则 close 时可能丢尾部。
      this.output.flush?.();
      return;
    }
    // 退化路径：按 UTF-8 字节数写，避免再次出现长度不一致。
    this.output.write(text, utf8ByteLength(text));
    this.output.flush?.();
  }

  close(): void {
    try {
      this.output.flush?.();
    } catch {
      // 已关闭时忽略。
    }
    try {
      this.output.close();
    } catch {
      // 已关闭时忽略。
    }
    try {
      this.input.close();
    } catch {
      // 已关闭时忽略。
    }
    try {
      this.transport.close(0);
    } catch {
      // 已关闭时忽略。
    }
  }
}

/**
 * `nsIServerSocket` 绑定。
 *
 * 约束：
 * - 只监听回环（`loopbackOnly = true`），端口传 0 让内核分配随机端口；
 * - 连接读取基于 `nsIScriptableInputStream`；无数据时返回空串，由上层按超时处理；
 * - **未在真实 Zotero 中验证**（本项目不允许真实开端口），见 HANDOFF 未验证项。
 */
export function createGeckoAgentSocketFactory(): AgentSocketFactory | null {
  const components = geckoComponents();
  if (!components) return null;
  const serverSocketClass = components.classes['@mozilla.org/network/server-socket;1'];
  const scriptableInputClass = components.classes['@mozilla.org/scriptableinputstream;1'];
  if (!serverSocketClass || !scriptableInputClass) return null;

  return {
    bind({ port, loopbackOnly, backlog = 5 }) {
      const socket = serverSocketClass.createInstance(
        components.interfaces.nsIServerSocket,
      ) as GeckoSocketLike;
      socket.init(port, loopbackOnly, backlog);
      return {
        get port() {
          return socket.port;
        },
        listen(handler) {
          socket.asyncListen({
            onSocketAccepted(_socket: unknown, transport: unknown) {
              const typed = transport as GeckoTransportLike;
              const rawInput = typed.openInputStream(0, 0, 0);
              const wrapper = scriptableInputClass.createInstance(
                components.interfaces.nsIScriptableInputStream,
              ) as { init(stream: unknown): void } & GeckoInputLike;
              wrapper.init(rawInput);
              const output = typed.openOutputStream(0, 0, 0);
              const remote = (typed as { host?: string }).host ?? null;
              handler.onConnection(new GeckoConnection(typed, wrapper, output), remote);
            },
            onStopListening() {
              // 服务停止由 12 的 stop() 负责，这里不需要额外动作。
            },
          });
        },
        close() {
          socket.close();
        },
      };
    },
  };
}

// 归一化逻辑见 local-path.ts；这里保留导出以兼容既有调用点。
export { normalizeLocalPath } from './local-path.js';
import { normalizeLocalPath } from './local-path.js';

interface NsIFileLike {
  exists(): boolean;
  remove(recursive: boolean): void;
}

/**
 * Gecko 在 Windows 上不接受混合分隔符：`E:\Zotero/paper-enricher/x.json`
 * 会抛 NS_ERROR_FILE_UNRECOGNIZED_PATH。发现文件路径由契约用 `/` 拼接，
 * 因此在真正触盘前统一成本机分隔符。
 */
/** 仅用于测试：直接构造连接对象，验证写流行为。 */
export function createGeckoConnectionForTest(
  transport: GeckoTransportLike,
  input: GeckoInputLike,
  output: GeckoOutputLike,
): AgentConnection {
  return new GeckoConnection(transport, input, output);
}

/** 发现文件读写：走 `Zotero.File`（写入）与 nsIFile（删除）。 */
export function createZoteroDiscoveryWriter(zotero: RuntimeZotero): AgentDiscoveryWriter {
  return {
    async write(filePath, content) {
      if (!zotero.File?.putContentsAsync) throw new Error('Zotero.File.putContentsAsync 不可用');
      await zotero.File.putContentsAsync(normalizeLocalPath(filePath), content);
    },
    async remove(filePath) {
      const file = zotero.File?.pathToFile?.(normalizeLocalPath(filePath)) as unknown;
      const target = file as NsIFileLike | null;
      if (!target || typeof target.exists !== 'function') return;
      try {
        if (target.exists()) target.remove(false);
      } catch {
        // 文件已不存在或不可删：停止流程不应因此失败。
      }
    },
  };
}
