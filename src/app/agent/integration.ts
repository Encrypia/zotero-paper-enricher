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
import { createAgentCatalogPort, createAgentCollectionWritePort } from './catalog.js';
import { createAgentEndpoint, type AgentEndpoint, type AgentEndpointStatus } from './http-server.js';
import { createGeckoPromptService, type PromptService } from '../adapters/prompt-service.js';
import { normalizeLocalPath } from '../adapters/agent-socket.js';
import { joinLocalPath } from '../adapters/local-path.js';
import type { AgentPanelActivity, AgentPanelApi, AgentPanelSnapshot } from './panel.js';
import type { AgentContentReader } from '../../contracts/agent.js';
import type { AgentPairingDecider } from '../../agent/index.js';
import { createPairingDialog } from '../adapters/pairing-dialog.js';
import { createAgentMetadataRepair } from './metadata.js';
import type { AgentPermission } from '../../contracts/agent.js';
import { normalizeNoteVariants } from '../../contracts/storage.js';
import { readRemarkLine } from '../adapters/remark.js';

export const AGENT_SETTINGS_KEY = 'agent.settings';
export const AGENT_INSTANCE_KEY = 'agent.instanceId';

/**
 * 自助配对签发的权限。
 *
 * 与界面配对一致：读、补缺、写收藏夹；覆盖/删除/付费 AI 仍然不开放。
 */
const PAIRING_PERMISSIONS: AgentPermission[] = ['read', 'fill_missing', 'write_collection'];

export interface AgentSettings {
  /** 只控制外部 Agent 接入，不影响插件自身的 AI 调用。 */
  enabled: boolean;
  /**
   * 用户是否在界面上明确做过选择。
   * 旧版本默认开启，留下的 `enabled:true` 不算用户选择；没有这个标记时按新默认（关闭）处理。
   */
  decidedByUser: boolean;
  /** 审计写入失败时是否允许继续（默认阻止）。 */
  allowAuditSkip: boolean;
  /**
   * 自助配对时是否跳过确认框。
   *
   * 默认 false：外部程序请求接入必须由用户在 Zotero 弹框里点「允许」。
   * 打开后等于允许任何本机进程自助接入，仅在你完全信任本机环境时开启。
   */
  autoApprovePairing: boolean;
  /**
   * 一次性迁移标记：0.5.4 把默认值从"关闭"改成"开启"。
   * 没有这个标记的旧设置会被当作"从未选择过"，按新默认开启。
   */
  pairingUpgraded?: boolean;
  auditRetentionDays: number;
  maxItemsPerRequest: number;
  selectionSnapshotTtlMinutes: number;
  /** 浏览器来源白名单；默认空 = 拒绝一切带 Origin 的请求。 */
  allowedOrigins: string[];
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  /**
   * 默认开启：装好插件、开着 Zotero 就能被本机程序请求（每次仍需在弹窗里同意）。
   * 用户仍可在设置里关掉，关掉后端点停止监听、发现文件删除。
   */
  enabled: true,
  decidedByUser: false,
  allowAuditSkip: false,
  autoApprovePairing: false,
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
  // 只有用户在界面上明确选择过，才认可已保存的开关值；
  // 否则沿用新默认（关闭），避免旧版本留下的 enabled:true 让接入被动开启。
  const decidedByUser = stored.decidedByUser === true;
  // 0.5.4 起默认开启。旧版本"默认关闭"留下的 enabled:false 不算用户选择，
  // 用一次性迁移标记把它打开一次；用户之后主动关闭仍会被记住。
  const migrated = stored.pairingUpgraded === true;
  const enabled =
    migrated && typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_AGENT_SETTINGS.enabled;
  return {
    enabled,
    decidedByUser,
    allowAuditSkip:
      typeof stored.allowAuditSkip === 'boolean' ? stored.allowAuditSkip : DEFAULT_AGENT_SETTINGS.allowAuditSkip,
    autoApprovePairing:
      typeof stored.autoApprovePairing === 'boolean'
        ? stored.autoApprovePairing
        : DEFAULT_AGENT_SETTINGS.autoApprovePairing,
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
  /** 可选只读本地 PDF 适配器，不查找或下载附件。 */
  pdfText?: import('../../modules/abstract/index.js').PdfTextSource;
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
  /** v0.2.1：供「AI 接入」窗口使用的面板接口。 */
  readonly panel: AgentPanelApi;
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
  // 一次性迁移：旧版本默认关闭留下的 enabled:false 不算用户选择，
  // 升级到 0.5.4 后按新默认打开一次，并写下标记，之后用户的选择才会被记住。
  if (readJsonPref<Partial<AgentSettings>>(prefs, AGENT_SETTINGS_KEY, {}).pairingUpgraded !== true) {
    writeJsonPref(prefs, AGENT_SETTINGS_KEY, {
      ...readJsonPref<Partial<AgentSettings>>(prefs, AGENT_SETTINGS_KEY, {}),
      enabled: DEFAULT_AGENT_SETTINGS.enabled,
      pairingUpgraded: true,
    });
    settings.enabled = DEFAULT_AGENT_SETTINGS.enabled;
  }
  const prompts: PromptService = options.promptService ?? createGeckoPromptService();
  // 配对确认用插件自己的模态窗口：系统 confirmEx 在 Zotero 10 上会弹空框。
  const pairingDialog = createPairingDialog({ zotero, logger });
  /** 延后执行的中断任务回收不能在 stop() 之后继续跑。 */
  let stopped = false;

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
  // 目录读取与收藏夹写入：读 Zotero + 插件存储，写只经 storage 的统一写入与撤销。
  const catalogOptions = { zotero, services, defaultLibraryId: zotero.Libraries?.userLibraryID ?? 1 };
  const catalog = createAgentCatalogPort(catalogOptions);
  const collectionWriter = createAgentCollectionWritePort(catalogOptions);
  // 书目字段回填：修复"按 DOI 新建只有题名+DOI"的瘦条目（只写空值）。
  const metadataRepair = createAgentMetadataRepair({
    zotero,
    services,
    maxItems: settings.maxItemsPerRequest,
  });

  /**
   * 只读内容通道：简记与关键词。
   * 只走插件自己的存储（storage），不触发任何模型调用。
   */
  const content: AgentContentReader = {
    ...(services.storage.affiliations ? { readAffiliation: (item: import('../../contracts/identity.js').ItemRef, ctx: import('../../contracts/jobs.js').JobContext) => services.storage.affiliations!.readAffiliation(item, ctx) } : {}),
    readAbstract: (item, ctx) => services.storage.readAbstract(item, ctx),
    ...(options.pdfText ? { readText: (item: import('../../contracts/identity.js').ItemRef, maxPages: number, ctx: import('../../contracts/jobs.js').JobContext) => options.pdfText!.readFirstPages(item, maxPages, ctx) } : {}),
    async readNote(item, ctx) {
      const notes = await options.services.storage.readNotes(item, ctx);
      if (notes.status !== 'success' || !notes.value) return null;

      let remark: string | null = null;
      const extraStore = options.services.storage.extra;
      if (extraStore) {
        try {
          const extra = await extraStore.readExtra(item, ctx);
          if (extra.status === 'success' && extra.value) {
            remark = readRemarkLine(extra.value);
          }
        } catch {
          // remark 读不到不影响简记本身。
        }
      }
      return { variants: normalizeNoteVariants(notes.value.variants), remark };
    },
  };

  const runtime = createAgentRuntime({
    instanceId,
    pluginVersion: options.pluginVersion,
    contractsVersion: options.contractsVersion,
    library,
    enrichment,
    content,
    catalog,
    collectionWriter,
    metadataRepair,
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

  const discoveryWriter = options.discoveryWriter ?? createZoteroDiscoveryWriter(zotero);
  const discoveryDirectory =
    options.discoveryDirectory ??
    (zotero.DataDirectory?.dir ? joinLocalPath(zotero.DataDirectory.dir, 'paper-enricher') : '');
  if (!discoveryDirectory) {
    logger.warn('无法确定插件数据目录，Agent 发现文件不会写入');
  }

  /**
   * 连接级诊断：socket 建立失败时写进 `<数据目录>/paper-enricher/agent-debug.log`。
   * 插件内部异常在客户端看来只是"连接被断开"，没有这份日志就无法定位。
   */
  const diagLines: string[] = [];
  const diag = (message: string): void => {
    logger.debug(`[agent-socket] ${message}`);
    diagLines.push(`${now()} ${message}`);
    if (diagLines.length > 300) diagLines.shift();
    if (!discoveryDirectory) return;
    const path = joinLocalPath(discoveryDirectory, 'agent-debug.log');
    try {
      const write = zotero.File?.putContentsAsync?.(path, `${diagLines.join('\n')}\n`);
      if (write && typeof write.then === 'function') write.then(undefined, () => undefined);
    } catch {
      // 诊断失败不影响服务。
    }
  };

  const socketFactory =
    options.socketFactory === undefined ? createGeckoAgentSocketFactory({ diag }) : options.socketFactory;

  const endpointSettings = {
    enabled: settings.enabled && Boolean(discoveryDirectory),
    allowedOrigins: settings.allowedOrigins,
  };

  const endpoint = createAgentEndpoint({
    runtime,
    socketFactory,
    discoveryWriter,
    discoveryDirectory,
    logger,
    now,
    pluginVersion: options.pluginVersion,
    settings: endpointSettings,
    diag,
    // 前向引用：决策器在下面定义，只有收到请求时才会执行。
    pairingDecider: (request) => decidePairing(request),
  });

  const pairClient: AgentIntegration['pairClient'] = async (displayName) => {
    const code = runtime.auth.createPairingCode({ permissions: PAIRING_PERMISSIONS });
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

  /**
   * 自助配对。
   *
   * 默认**必须由用户点确认框**：任何本机程序都能发起请求，只有用户点「允许」才签发凭据。
   * 设置里显式开启 `autoApprovePairing` 后才跳过确认——那等于允许任何本机进程自助接入，
   * 因此默认关闭并单独告警。
   */
  /**
   * 自助配对前的审计写入。
   *
   * 此时还没有 clientId（还没配对），所以按"本机用户与外部程序之间的握手"记录；
   * 写失败不影响配对本身，只记日志——审计中断不该让用户连不上。
   */
  const recordAudit = async (
    kind: 'request_accepted' | 'request_rejected',
    summary: string,
    details: Record<string, unknown> | null,
  ): Promise<void> => {
    try {
      await runtime.activity.appendEvent({
        auditId: `audit-pair-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        at: now(),
        instanceId,
        actor: 'agent',
        clientId: null,
        requestId: null,
        jobId: null,
        operationId: null,
        kind,
        libraryId: null,
        itemKey: null,
        summary,
        details,
      });
    } catch (error) {
      logger.warn('配对审计写入失败', { reason: error instanceof Error ? error.message : String(error) });
    }
  };

  let lastPairPromptAt = 0;
  const decidePairing: AgentPairingDecider = async (request) => {
    const current = readAgentSettings(prefs);
    if (!current.enabled) {
      return { granted: false, reason: '用户未开启 AI 接入' };
    }
  const approved = current.autoApprovePairing
      ? true
      : (() => {
          // 60 秒内只弹一次，避免本机程序反复骚扰。
          if (Date.now() - lastPairPromptAt < 60_000) return false;
          lastPairPromptAt = Date.now();
          const shown = pairingDialog({
            clientName: request.clientName,
            remoteAddress: request.remoteAddress,
            permissions: PAIRING_PERMISSIONS,
          });
          // 勾了"以后自动同意"就记住；关闭该设置后，下次重新走确认窗口。
          if (shown.autoApprove) {
            writeAgentSettings(prefs, { autoApprovePairing: true });
            logger.info('用户勾选“以后自动同意”，已开启自动配对');
          }
          return shown.confirmed;
        })();
    if (!approved) {
      logger.warn('自助配对被拒绝', { clientName: request.clientName });
      await recordAudit('request_rejected', '自助配对请求被拒绝', { clientName: request.clientName, remoteAddress: request.remoteAddress });
      return {
        granted: false,
        reason: current.autoApprovePairing
          ? '用户已关闭 AI 接入'
          : '未获用户确认（或是 60 秒内重复请求），请在 Zotero 窗口点「允许」，或手动生成配对码',
      };
    }
    const code = runtime.auth.createPairingCode({ permissions: PAIRING_PERMISSIONS });
    const result = await runtime.auth.pair({
      code: code.code,
      displayName: request.clientName ?? 'AI 接入客户端',
    });
    if (!result.ok || !result.token || !result.client) {
      return { granted: false, reason: result.error?.message ?? '配对失败' };
    }
    logger.info('自助配对成功', { clientId: result.client.clientId });
    await recordAudit(
      'request_accepted',
      current.autoApprovePairing ? '自助配对（已按设置自动放行）' : '自助配对（用户已确认）',
      { clientId: result.client.clientId, clientName: request.clientName },
    );
    return {
      granted: true,
      clientId: result.client.clientId,
      token: result.token,
      permissions: result.client.permissions,
    };
  };

  const describeStatus: AgentIntegration['describeStatus'] = async () => {
    const snapshot = await readSnapshot();
    const clients = snapshot.clients.length
      ? `（${snapshot.clients.map((entry) => entry.displayName || entry.clientId).join('、')}）`
      : '';
    return [
      `端点：${snapshot.running ? snapshot.url : '未启动'}${snapshot.reason ? `（${snapshot.reason}）` : ''}`,
      `发现文件：${snapshot.discoveryPath ?? '—'}`,
      `服务标识：zotero-paper-enricher-agent（不是 23119，也不是 8080）`,
      `实例：${snapshot.instanceId}`,
      `协议：${snapshot.protocol}`,
      `已配对客户端：${snapshot.clients.length}${clients}`,
      `审计：${snapshot.auditMode}`,
    ].join('\n');
  };

  /** 最近调用记录：供窗口与「状态」共用同一份审计数据。 */
  const readActivity = async (limit = 12): Promise<AgentPanelActivity[]> => {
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
        runtime.createContext('agent-panel'),
      );
      return page.items.map((event) => ({ at: event.at, kind: event.kind, summary: event.summary }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return [{ at: now(), kind: 'error', summary: `读取调用记录失败：${message}` }];
    }
  };

  /**
   * 面板快照：窗口一次取全，避免窗口里发多次调用。
   * 发现文件路径在这里归一化，避免显示 `E:\x/y.json` 这种混合分隔符。
   */
  const readSnapshot = async (): Promise<AgentPanelSnapshot> => {
    const current = endpoint.status();
    const paired = await runtime.auth.listClients();
    const activity = await readActivity(12);
    return {
      enabled: endpointSettings.enabled,
      running: current.running,
      url: current.url,
      reason: current.reason,
      discoveryPath: current.discoveryPath ? normalizeLocalPath(current.discoveryPath) : null,
      instanceId: runtime.config.instanceId,
      protocol: `${runtime.config.protocolVersion} · MCP ${MCP_PROTOCOL_VERSION}`,
      auditMode:
        runtime.config.auditOnFailure === 'block' ? '写入失败即阻止新任务' : '写入失败仍继续（结果待核查）',
      clients: paired
        .filter((entry) => !entry.revokedAt)
        .map((entry) => ({
          clientId: entry.clientId,
          displayName: entry.displayName,
        })),
      activity,
    };
  };

  const panel: AgentPanelApi = {
    readSnapshot,
    async isEnabled() {
      return endpointSettings.enabled;
    },
    async setEnabled(enabled) {
      if (enabled && !discoveryDirectory) {
        throw new Error('无法确定插件数据目录，不能开启接入');
      }
      // 先写 prefs：重启后仍保持用户选择。
      const stored = writeAgentSettings(prefs, { enabled, decidedByUser: true });
      endpointSettings.enabled = stored.enabled && Boolean(discoveryDirectory);
      if (endpointSettings.enabled) {
        await endpoint.start();
      } else {
        await endpoint.stop();
      }
      return readSnapshot();
    },
    async pair(displayName) {
      if (!endpointSettings.enabled) {
        return { ok: false, clientId: null, token: null, expiresAt: null, error: 'Agent 接入未开启' };
      }
      const result = await pairClient(displayName.trim() || null);
      return {
        ok: result.ok && Boolean(result.token),
        clientId: result.clientId,
        token: result.token,
        expiresAt: result.expiresAt,
        error: result.error,
      };
    },
    async revokeClient(clientId) {
      const revoked = await runtime.auth.revoke(clientId);
      return Boolean(revoked);
    },
  };

  const menuItems: ExtraToolMenuItem[] = [
    {
      id: 'agent.panel',
      label: 'AI 接入',
      contributionId: runtime.contribution.moduleId,
      onCommand: (window: RuntimeMainWindow) => {
        const open = window.openDialog;
        if (typeof open !== 'function') {
          prompts.alert(window, 'AI 接入', '当前窗口不支持打开对话框。');
          return;
        }
        open.call(
          window,
          'chrome://paper-enricher/content/agent.xhtml',
          'pe-agent-window',
          'chrome,centerscreen,resizable,width=780,height=680',
          { panel },
        );
      },
    },
  ];

  return {
    runtime,
    endpoint,
    contribution: runtime.contribution,
    settings,
    menuItems,
    panel,
    async start() {      /**
       * 回收上次未结束的任务：标 cancelled + interruption.reason='process_restart'，不自动续跑。
       *
       * 这一步要读整份插件存储（真实使用中几十 MB），放在启动路径里会让 Zotero 启动明显卡顿，
       * 所以延后几秒在空闲时做；失败只记日志，不影响 Agent 接入面。
       */
      const recover = (): void => {
        if (stopped) return;
        void runtime
          .recoverInterruptedJobs()
          .then((recovered) => {
            if (recovered.length) logger.warn('已把上次未结束的 Agent 任务标记为中断', { count: recovered.length });
          })
          .catch((error: unknown) => {
            logger.warn('回收中断任务失败', { error: error instanceof Error ? error.message : String(error) });
          });
      };
      if (typeof setTimeout === 'function') setTimeout(recover, 500);
      else recover();
      return endpoint.start();
    },
    async stop() {
      stopped = true;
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
      return writeAgentSettings(prefs, patch.enabled === undefined ? patch : { ...patch, decidedByUser: true });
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
