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

class GeckoConnection implements AgentConnection {
  constructor(
    private readonly transport: GeckoTransportLike,
    private readonly input: GeckoInputLike,
    private readonly output: GeckoOutputLike,
  ) {}

  async read(): Promise<string | null> {
    const available = this.input.available();
    if (available > 0) return this.input.read(available);
    if (this.transport.isAlive && !this.transport.isAlive()) return null;
    return '';
  }

  write(text: string): void {
    this.output.write(text, text.length);
    this.output.flush?.();
  }

  close(): void {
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

interface NsIFileLike {
  exists(): boolean;
  remove(recursive: boolean): void;
}

/**
 * Gecko 在 Windows 上不接受混合分隔符：`E:\Zotero/paper-enricher/x.json`
 * 会抛 NS_ERROR_FILE_UNRECOGNIZED_PATH。发现文件路径由契约用 `/` 拼接，
 * 因此在真正触盘前统一成本机分隔符。
 */
export function normalizeLocalPath(filePath: string): string {
  return /^[A-Za-z]:/.test(filePath) || filePath.startsWith('\\\\') ? filePath.replace(/\//g, '\\') : filePath;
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
