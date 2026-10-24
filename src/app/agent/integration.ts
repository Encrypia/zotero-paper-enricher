import type { AgentDiscoveryWriter, AgentRuntime } from '../../agent/index.js';
import type { UiContribution } from '../../contracts/agent.js';
import { AGENT_DISCOVERY_NOTE, MCP_PROTOCOL_VERSION, createAgentRuntime } from '../../agent/index.js';
import type { JobLogger } from '../../contracts/logging.js';
import type { ServiceMap } from '../../contracts/services.js';
import type { JobQueue } from '../../core/index.js';
import type { StorageBackend } from '../../modules/storage/index.js';
import type { CredentialStore } from '../adapters/credentials.js';
import { createAgentCredentialVault, createBackendAgentJobStore, createPrefsAgentClientStore, createStorageActivityStore } from '../adapters/agent-store.js';
import { createAgentLibraryPort } from '../adapters/agent-library.js';
import {
  createGeckoAgentSocketFactory,
  createZoteroDiscoveryWriter,
  type AgentSocketFactory,
} from '../adapters/agent-socket.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from '../adapters/prefs.js';
import type { RuntimeMainWindow, RuntimeZotero } from '../runtime.js';
import type { ExtraToolMenuItem } from '../ui.js';
import { createAgentEnrichmentPort } from './enrichment.js';
import { createAgentEndpoint, type AgentEndpoint, type AgentEndpointStatus } from './http-server.js';
import { createGeckoPromptService, type PromptService } from '../adapters/prompt-service.js';

export const AGENT_SETTINGS_KEY = 'agent.settings';
export const AGENT_INSTANCE_KEY = 'agent.instanceId';

export interface AgentSettings {
  /** 只控制外部 Agent 接入，不影响插件自身的 AI 调用。 */
  enabled: boolean;
  /** 审计写入失败时是否允许继续（默认阻止）。 */
  allowAuditSkip: boolean;
  auditRetentionDays: number;
  maxItemsPerRequest: number;
  selectionSnapshotTtlMinutes: number;
  /** 浏览器来源白名单；默认空 = 拒绝一切带 Origin 的请求。 */
  allowedOrigins: string[];
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  enabled: true,
  allowAuditSkip: false,
  auditRetentionDays: 90,
  maxItemsPerRequest: 200,
  selectionSnapshotTtlMinutes: 10,
  allowedOrigins: [],
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

export function readAgentSettings(prefs: PrefAccess): AgentSettings {
  const stored = readJsonPref<Partial<AgentSettings>>(prefs, AGENT_SETTINGS_KEY, {});
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_AGENT_SETTINGS.enabled,
    allowAuditSkip:
      typeof stored.allowAuditSkip === 'boolean' ? stored.allowAuditSkip : DEFAULT_AGENT_SETTINGS.allowAuditSkip,
    auditRetentionDays: clamp(
      typeof stored.auditRetentionDays === 'number' ? stored.auditRetentionDays : DEFAULT_AGENT_SETTINGS.auditRetentionDays,
      1,
      3650,
    ),
    maxItemsPerRequest: clamp(
      typeof stored.maxItemsPerRequest === 'number' ? stored.maxItemsPerRequest : DEFAULT_AGENT_SETTINGS.maxItemsPerRequest,
      1,
      1000,
    ),
    selectionSnapshotTtlMinutes: clamp(
      typeof stored.selectionSnapshotTtlMinutes === 'number'
        ? stored.selectionSnapshotTtlMinutes
        : DEFAULT_AGENT_SETTINGS.selectionSnapshotTtlMinutes,
      1,
      1440,
    ),
    allowedOrigins: Array.isArray(stored.allowedOrigins)
      ? stored.allowedOrigins.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
      : [],
  };
}

/** 设置写回 prefs；`AgentRuntime` 的 limits 在启动时快照，修改后需重启生效。 */
export function writeAgentSettings(prefs: PrefAccess, patch: Partial<AgentSettings>): AgentSettings {
  const merged: AgentSettings = { ...readAgentSettings(prefs), ...patch };
  writeJsonPref(prefs, AGENT_SETTINGS_KEY, merged);
  return merged;
}

export interface AgentIntegrationOptions {
  zotero: RuntimeZotero;
  services: ServiceMap;
  queue: JobQueue;
  logger: JobLogger;
  prefs: PrefAccess;
  backend: StorageBackend;
  credentialStore: CredentialStore;
  pluginVersion: string;
  contractsVersion: string;
  now?: () => string;
  /** 缺省用 Gecko `nsIServerSocket`；测试注入 fake。 */
  socketFactory?: AgentSocketFactory | null;
  discoveryWriter?: AgentDiscoveryWriter;
  discoveryDirectory?: string;
  /** 测试注入固定实例标识，避免写 prefs。 */
  instanceId?: string;
  /** 对话框服务；缺省用 `Services.prompt`（Zotero 主窗口没有 window.alert）。 */
  promptService?: PromptService;
}

export interface AgentIntegration {
  readonly runtime: AgentRuntime;
  readonly endpoint: AgentEndpoint;
  readonly contribution: UiContribution;
  readonly settings: AgentSettings;
  readonly menuItems: readonly ExtraToolMenuItem[];
  start(): Promise<AgentEndpointStatus>;
  stop(): Promise<void>;
  status(): Promise<AgentEndpointStatus & { pairedClients: number }>;
  /** 直接处理一次请求（测试与排障；不经过 socket）。 */
  handleRequest(request: Parameters<AgentEndpoint['handle']>[0]): Promise<Awaited<ReturnType<AgentEndpoint['handle']>>>;
  updateSettings(patch: Partial<AgentSettings>): AgentSettings;
  /** 生成一次性配对码并用它完成配对，返回"只显示一次"的凭据。 */
  pairClient(displayName: string | null): Promise<{ ok: boolean; token: string | null; clientId: string | null; code: string; expiresAt: string; error: string | null }>;
  revokeClient(clientId: string): Promise<boolean>;
  describeStatus(): Promise<string>;
}

function randomInstanceId(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (crypto?.randomUUID) return `pe-${crypto.randomUUID()}`;
  return `pe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 13（Agent 接入面）的装配。
 *
 * 只做接线：端口实现、socket 绑定、发现文件、菜单命令与设置持久化；
 * 协议/鉴权/审计编排都在 `src/agent` 内。
 */
export function createAgentIntegration(options: AgentIntegrationOptions): AgentIntegration {
  const { zotero, services, prefs } = options;
  const now = options.now ?? (() => new Date().toISOString());
  const logger = options.logger.child('agent');
  const settings = readAgentSettings(prefs);
  const prompts: PromptService = options.promptService ?? createGeckoPromptService();

  const instanceId = options.instanceId ?? readJsonPref<string | null>(prefs, AGENT_INSTANCE_KEY, null) ?? (() => {
    const generated = randomInstanceId();
    writeJsonPref(prefs, AGENT_INSTANCE_KEY, generated);
    return generated;
  })();

  const activity = createStorageActivityStore(options.backend);
  const jobs = createBackendAgentJobStore(options.backend);
  const clients = createPrefsAgentClientStore(prefs);
  const credentials = createAgentCredentialVault(options.credentialStore);
  const library = createAgentLibraryPort({ zotero, defaultLibraryId: zotero.Libraries?.userLibraryID ?? 1 });
  const enrichment = createAgentEnrichmentPort({ services, logger, now });

  const runtime = createAgentRuntime({
    instanceId,
    pluginVersion: options.pluginVersion,
    contractsVersion: options.contractsVersion,
    library,
    enrichment,
    jobs,
    activity,
    clients,
    credentials,
    logger,
    now,
    // 复用 core 队列：幂等、取消与限速策略与插件其它任务一致。
    queue: options.queue,
    limits: {
      maxItemsPerRequest: settings.maxItemsPerRequest,
      auditRetentionDays: settings.auditRetentionDays,
      selectionSnapshotTtlMs: settings.selectionSnapshotTtlMinutes * 60_000,
    },
    auditOnFailure: settings.allowAuditSkip ? 'report_and_continue' : 'block',
  });

  const socketFactory =
    options.socketFactory === undefined ? createGeckoAgentSocketFactory() : options.socketFactory;
  const discoveryWriter = options.discoveryWriter ?? createZoteroDiscoveryWriter(zotero);
  const discoveryDirectory =
    options.discoveryDirectory ??
    (zotero.DataDirectory?.dir ? `${zotero.DataDirectory.dir.replace(/[\\/]+$/, '')}/paper-enricher` : '');
  if (!discoveryDirectory) {
    logger.warn('无法确定插件数据目录，Agent 发现文件不会写入');
  }

  const endpoint = createAgentEndpoint({
    runtime,
    socketFactory,
    discoveryWriter,
    discoveryDirectory,
    logger,
    now,
    pluginVersion: options.pluginVersion,
    settings: {
      enabled: settings.enabled && Boolean(discoveryDirectory),
      allowedOrigins: settings.allowedOrigins,
    },
  });

  const pairClient: AgentIntegration['pairClient'] = async (displayName) => {
    const code = runtime.auth.createPairingCode();
    const result = await runtime.auth.pair({ code: code.code, displayName });
    return {
      ok: result.ok && Boolean(result.token),
      token: result.token ?? null,
      clientId: result.client?.clientId ?? null,
      code: code.code,
      expiresAt: code.expiresAt,
      error: result.error?.message ?? null,
    };
  };

  const describeStatus: AgentIntegration['describeStatus'] = async () => {
    const current = endpoint.status();
    const paired = await runtime.auth.listClients();
    return [
      `端点：${current.running ? current.url : '未启动'}${current.reason ? `（${current.reason}）` : ''}`,
      `发现文件：${current.discoveryPath ?? '—'}`,
      `服务标识：zotero-paper-enricher-agent（不是 23119，也不是 8080）`,
      `实例：${runtime.config.instanceId}`,
      `协议：${runtime.config.protocolVersion} · MCP ${MCP_PROTOCOL_VERSION}`,
      `已配对客户端：${paired.length}${paired.length ? `（${paired.map((entry) => entry.displayName || entry.clientId).join('、')}）` : ''}`,
      `审计：${runtime.config.auditOnFailure === 'block' ? '写入失败即阻止新任务' : '写入失败仍继续（结果待核查）'}`,
    ].join('\n');
  };

  /** 最近调用记录：让「状态」也能看到审计历史，不必另开窗口。 */
  const describeRecentActivity = async (limit = 10): Promise<string> => {
    try {
      const page = await runtime.activity.queryEvents(
        {
          clientId: null,
          jobId: null,
          operationId: null,
          item: null,
          since: null,
          until: null,
          kinds: [],
          cursor: null,
          limit,
        },
        runtime.createContext('agent-menu'),
      );
      if (!page.items.length) return '（暂无记录）';
      return page.items.map((event) => `${event.at}  ${event.kind}  ${event.summary}`).join('\n');
    } catch (error) {
      return `（读取失败：${error instanceof Error ? error.message : String(error)}）`;
    }
  };

  const runMenuCommand = async (id: string, window: RuntimeMainWindow): Promise<void> => {
    if (id === 'agent.pairing-code') {
      if (!settings.enabled) {
        prompts.alert(window, 'AI 接入', 'Agent 接入已在设置里关闭，先在设置窗口启用后再配对。');
        return;
      }
      const displayName = prompts.promptText(
        window,
        'AI 接入 · 配对',
        '客户端名称（仅用于显示，不能作为认证依据）',
        'local-agent',
      );
      if (displayName === null) {
        prompts.alert(window, 'AI 接入', '已取消配对。');
        return;
      }
      const result = await pairClient(displayName.trim() || null);
      if (!result.ok || !result.token) {
        prompts.alert(window, 'AI 接入', `配对失败：${result.error ?? '未知错误'}`);
        return;
      }
      prompts.alert(
        window,
        'AI 接入 · 配对成功',
        [
          `客户端 ID：${result.clientId ?? '—'}`,
          '',
          '凭据（只显示这一次，请立即保存到 Agent 配置）：',
          result.token,
          '',
          `配对码 ${result.code} 已作废（原有效期至 ${result.expiresAt}）。`,
          '凭据放进 MCP 客户端的 Authorization 头；不要写进仓库、命令历史或截图。',
        ].join('\n'),
      );
      return;
    }

    if (id === 'agent.status') {
      const status = await describeStatus();
      const recent = await describeRecentActivity();
      prompts.alert(window, 'AI 接入 · 状态', `${status}\n\n最近调用：\n${recent}`);
      return;
    }

    if (id === 'agent.revoke') {
      const paired = await runtime.auth.listClients();
      if (!paired.length) {
        prompts.alert(window, 'AI 接入', '当前没有已配对的 Agent 客户端。');
        return;
      }
      const answer = prompts.promptText(
        window,
        'AI 接入 · 撤销',
        `要撤销哪个客户端？输入 clientId：\n${paired.map((entry) => `${entry.clientId} — ${entry.displayName}`).join('\n')}`,
        paired[0]?.clientId ?? '',
      );
      if (!answer) return;
      const revoked = await runtime.auth.revoke(answer.trim());
      prompts.alert(
        window,
        'AI 接入',
        revoked ? `已撤销客户端 ${revoked.clientId}` : '未找到该客户端，未做修改。',
      );
      return;
    }

    prompts.alert(window, 'AI 接入', `未知的 Agent 菜单命令：${id}`);
  };

  const menuItems: ExtraToolMenuItem[] = runtime.contribution.menuItems
    .filter((item) => item.contexts.includes('tools') && item.enabled)
    .sort((left, right) => left.order - right.order)
    .map((item) => ({
      id: item.id,
      label: item.label,
      contributionId: runtime.contribution.moduleId,
      onCommand: (window: RuntimeMainWindow) => {
        void runMenuCommand(item.id, window).catch((error: unknown) => {
          logger.error('Agent 菜单命令执行失败', {
            menu: item.id,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      },
    }));

  return {
    runtime,
    endpoint,
    contribution: runtime.contribution,
    settings,
    menuItems,
    async start() {
      // 先回收上次未结束的任务：标 cancelled + interruption.reason='process_restart'，不自动续跑。
      const recovered = await runtime.recoverInterruptedJobs();
      if (recovered.length) logger.warn('已把上次未结束的 Agent 任务标记为中断', { count: recovered.length });
      return endpoint.start();
    },
    async stop() {
      await endpoint.stop();
      // 等待在跑任务收尾（app 关闭时队列已先 cancelAll）。
      try {
        await runtime.whenIdle();
      } catch (error) {
        logger.warn('等待 Agent 任务结束时出错', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    async status() {
      const current = endpoint.status();
      const paired = await runtime.auth.listClients();
      return { ...current, pairedClients: paired.length };
    },
    handleRequest(request) {
      return endpoint.handle(request);
    },
    updateSettings(patch) {
      return writeAgentSettings(prefs, patch);
    },
    pairClient,
    async revokeClient(clientId) {
      const revoked = await runtime.auth.revoke(clientId);
      return Boolean(revoked);
    },
    describeStatus,
  };
}

/** 发现文件说明（供文档/诊断复用）。 */
export const AGENT_DISCOVERY_HELP = AGENT_DISCOVERY_NOTE;
