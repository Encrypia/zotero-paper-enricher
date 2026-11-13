import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentClientIdentity } from '../../src/contracts/agent.js';
import type { AgentJobRecord } from '../../src/agent/index.js';
import { DEFAULT_AGENT_PERMISSIONS } from '../../src/contracts/agent.js';
import type { JobContext } from '../../src/contracts/jobs.js';
import { createNullLogger } from '../../src/contracts/logging.js';
import { createPaperEnricherApp, type PaperEnricherApp } from '../../src/app/composition.js';
import { parseHttpResponse } from '../../src/app/agent/http-server.js';
import { readAgentSettings, writeAgentSettings, AGENT_SETTINGS_KEY } from '../../src/app/agent/integration.js';
import { writeJsonPref, type PrefAccess } from '../../src/app/adapters/prefs.js';
import { createGeckoConnectionForTest, createZoteroDiscoveryWriter, normalizeLocalPath } from '../../src/app/adapters/agent-socket.js';
import { createFakeZotero, addMainWindow, type FakeHttpHandler, type FakeItemInit, type FakeZotero } from './helpers/fake-runtime.js';
import {
  createFakeAgentSocketFactory,
  createFakeDiscoveryWriter,
  flush,
  httpRequestWire,
  type FakeAgentSocketFactory,
  type FakeDiscoveryWriter,
} from './helpers/fake-agent.js';

const FIXED_NOW = '2026-01-05T08:30:00.000Z';
const DISCOVERY_DIR = '/fake/zotero/paper-enricher';
const DISCOVERY_PATH = `${DISCOVERY_DIR}/agent-endpoint.json`;
const PORT = 54321;

const CROSSREF_BASE = 'https://api.crossref.org/works/';

function crossrefHandler(doi: string, abstract: string): FakeHttpHandler {
  return (_method, url) => {
    if (!url.startsWith(CROSSREF_BASE)) return { status: 404 };
    if (decodeURIComponent(url.slice(CROSSREF_BASE.length)) !== doi) return { status: 404 };
    return { status: 200, body: { message: { DOI: doi, abstract: `<jats:p>${abstract}</jats:p>` } } };
  };
}

interface AgentHarness {
  app: PaperEnricherApp;
  zotero: FakeZotero;
  socketFactory: FakeAgentSocketFactory;
  discovery: FakeDiscoveryWriter;
}

function buildAgentApp(options: {
  items?: FakeItemInit[];
  http?: FakeHttpHandler;
  instanceId?: string;
  started?: boolean;
  /** 显式指定 Agent 设置；缺省为「已开启」，便于测试端点行为。 */
  settings?: Record<string, unknown>;
} = {}): AgentHarness {
  const zotero = createFakeZotero({
    items: options.items ?? [],
    http: options.http ?? (() => undefined),
  });
  const socketFactory = createFakeAgentSocketFactory(PORT);
  const discovery = createFakeDiscoveryWriter();
  const app = createPaperEnricherApp({
    zotero,
    inMemory: true,
    logLevel: 'error',
    now: () => FIXED_NOW,
    pluginVersion: '0.2.0',
    agent: {
      socketFactory,
      discoveryWriter: discovery,
      discoveryDirectory: DISCOVERY_DIR,
      instanceId: options.instanceId ?? 'pe-test-instance',
      settings: options.settings ?? { enabled: true, decidedByUser: true },
    },
  });
  return { app, zotero, socketFactory, discovery };
}

function makeContext(): JobContext {
  return {
    jobId: 'test-job',
    signal: new AbortController().signal,
    logger: createNullLogger(),
    reportProgress() {},
    now: () => FIXED_NOW,
  };
}

function clientIdentity(overrides: Partial<AgentClientIdentity> = {}): AgentClientIdentity {
  return {
    clientId: 'client-test',
    displayName: 'test-agent',
    pairedAt: FIXED_NOW,
    permissions: [...DEFAULT_AGENT_PERMISSIONS],
    revokedAt: null,
    ...overrides,
  };
}

/** 从 history 里取 operation 记录的 id，用于断言审计事件与变更记录可串联。 */
function changesOperationId(entries: readonly { action: string; operationId: string | null }[]): string | null {
  return entries.find((entry) => entry.action === 'agent:operation')?.operationId ?? null;
}

test('Agent 菜单：放在「工具 → 开发者」下，且会清掉旧版本留下的嵌套子菜单', async (t) => {
  const { app, zotero } = buildAgentApp();
  t.after(async () => {
    await app.stop();
  });
  const win = addMainWindow(zotero);

  // 模拟热更新后旧实例残留的嵌套子菜单。
  const developerPopupBefore = win.document.getElementById('developer-menu')?.firstElementChild;
  const staleSubmenu = win.document.createElement('menu');
  staleSubmenu.setAttribute('id', 'paper-enricher-agent-menu');
  const stalePopup = win.document.createElement('menupopup');
  stalePopup.setAttribute('id', 'paper-enricher-agent-menu-popup');
  staleSubmenu.appendChild(stalePopup);
  developerPopupBefore?.appendChild(staleSubmenu);

  await app.start();
  app.onMainWindowLoad?.(win);

  const developerPopup = win.document.getElementById('developer-menu')?.firstElementChild;
  const developerIds =
    developerPopup?.descendantElements().map((element) => element.id) ?? [];
  assert.ok(
    developerIds.includes('agent.panel-tools'),
    '「AI 接入」应出现在「工具 → 开发者」里',
  );
  assert.equal(
    win.document.getElementById('paper-enricher-agent-menu'),
    null,
    '旧的嵌套子菜单应被清掉',
  );

  // 工具菜单一级不应出现 Agent 条目。
  const toolsIds = win
    .popupChildren('menu_ToolsPopup')
    .flatMap((child) => [child.id, ...child.descendantElements().map((element) => element.id)]);
  assert.deepEqual(
    toolsIds.filter((id) => id.startsWith('agent.')),
    [],
    'Agent 条目不应出现在工具菜单一级',
  );
});

test('Agent 接入默认开启：装好插件、开着 Zotero 就能被本机程序申请（仍需弹窗同意）', async (t) => {
  // 不传 settings：走默认值。
  const { app } = buildAgentApp({ settings: {} });
  t.after(async () => {
    await app.stop();
  });
  await app.start();

  const panel = app.agent?.panel;
  assert.ok(panel);
  const snapshot = await panel.readSnapshot();
  assert.equal(snapshot.enabled, true, '默认应为开启');
  assert.equal(snapshot.running, true, '开启时应监听端口');

  // 用户仍可主动关闭，关闭后端点停止监听。
  const disabled = await panel.setEnabled(false);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.running, false);
  assert.match(disabled.reason ?? '', /关闭|已停止/);
});

test('旧版本"默认关闭"留下的设置按新默认开启一次，之后尊重用户选择', () => {
  const store = new Map<string, unknown>();
  const prefs: PrefAccess = {
    get: (key) => store.get(key),
    set: (key, value) => {
      store.set(key, value);
    },
  };
  // 模拟旧版本写下的设置：没有 pairingUpgraded 标记（哪怕 enabled:false 也不算用户选择）。
  writeJsonPref(prefs, AGENT_SETTINGS_KEY, {
    enabled: false,
    decidedByUser: true,
    allowAuditSkip: false,
    auditRetentionDays: 90,
    maxItemsPerRequest: 200,
    selectionSnapshotTtlMinutes: 10,
    allowedOrigins: [],
  });

  assert.equal(readAgentSettings(prefs).enabled, true, '未迁移时按新默认开启');

  // 打上迁移标记后，用户的显式关闭才被记住。
  writeAgentSettings(prefs, { enabled: false, pairingUpgraded: true });
  assert.equal(readAgentSettings(prefs).enabled, false);

  // 再显式开启，也应当被记住。
  writeAgentSettings(prefs, { enabled: true, decidedByUser: true });
  assert.equal(readAgentSettings(prefs).enabled, true);
});

test('Agent 菜单：点击「AI 接入」打开窗口，而不是弹对话框', async (t) => {
  const { app, zotero } = buildAgentApp();
  t.after(async () => {
    await app.stop();
  });
  const win = addMainWindow(zotero);
  await app.start();
  app.onMainWindowLoad?.(win);

  const agent = app.agent;
  assert.ok(agent);
  agent.menuItems[0]?.onCommand(win);

  assert.equal(win.openDialogs.length, 1, '应打开一个窗口');
  const dialog = win.openDialogs[0];
  assert.match(dialog?.url ?? '', /content\/agent\.xhtml$/, '打开的应是 AI 接入窗口');
  const args = dialog?.args as { panel?: { readSnapshot?: unknown } } | undefined;
  assert.equal(typeof args?.panel?.readSnapshot, 'function', '窗口需要通过 panel 接口取状态');
});

test('Agent 面板：可开启/关闭接入，并反映到端点与设置', async (t) => {
  const { app } = buildAgentApp();
  t.after(async () => {
    await app.stop();
  });
  await app.start();
  const panel = app.agent?.panel;
  assert.ok(panel);

  const initial = await panel.readSnapshot();
  assert.equal(initial.enabled, true);
  assert.equal(initial.running, true);
  assert.match(initial.url ?? '', /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  // POSIX 路径保持原样；Windows 路径的分隔符归一化由 normalizeLocalPath 单测覆盖。
  assert.equal(initial.discoveryPath, DISCOVERY_PATH);

  const off = await panel.setEnabled(false);
  assert.equal(off.enabled, false);
  assert.equal(off.running, false);
  assert.equal(off.discoveryPath, null, '关闭后应删除发现文件');
  assert.equal(await panel.isEnabled(), false);

  const on = await panel.setEnabled(true);
  assert.equal(on.enabled, true);
  assert.equal(on.running, true);
  assert.ok(on.discoveryPath);
});

test('Agent 面板：配对产生一次性凭据，撤销后客户端消失', async (t) => {
  const { app } = buildAgentApp();
  t.after(async () => {
    await app.stop();
  });
  await app.start();
  const panel = app.agent?.panel;
  assert.ok(panel);

  assert.deepEqual((await panel.readSnapshot()).clients, []);

  const paired = await panel.pair('检测客户端');
  assert.equal(paired.ok, true);
  assert.ok((paired.token ?? '').length > 0, '应返回一次性凭据');
  assert.ok(paired.clientId);

  const afterPair = await panel.readSnapshot();
  assert.equal(afterPair.clients.length, 1);
  assert.equal(afterPair.clients[0]?.displayName, '检测客户端');

  assert.equal(await panel.revokeClient(paired.clientId ?? ''), true);
  assert.deepEqual((await panel.readSnapshot()).clients, []);
});

test('Agent 面板：接入关闭时不允许配对', async (t) => {
  const { app } = buildAgentApp();
  t.after(async () => {
    await app.stop();
  });
  await app.start();
  const panel = app.agent?.panel;
  assert.ok(panel);
  await panel.setEnabled(false);

  const paired = await panel.pair('不该成功');
  assert.equal(paired.ok, false);
  assert.match(paired.error ?? '', /未开启/);
});

test('Agent 发现文件：路径被归一化为本机分隔符后才触盘', async () => {
  const written: string[] = [];
  const writer = createZoteroDiscoveryWriter({
    File: {
      putContentsAsync: async (filePath: string) => {
        written.push(filePath);
      },
      pathToFile: (filePath: string) => ({ exists: () => false, remove: () => undefined, path: filePath }),
    },
  } as unknown as Parameters<typeof createZoteroDiscoveryWriter>[0]);

  await writer.write('E:\\Zotero/paper-enricher/agent-endpoint.json', '{}');
  // 混合分隔符是 NS_ERROR_FILE_UNRECOGNIZED_PATH 的直接原因。
  assert.deepEqual(written, ['E:\\Zotero\\paper-enricher\\agent-endpoint.json']);
});

test('响应写入：中文按 UTF-8 字节写入，避免 Content-Length 与实际字节不一致', () => {
  // 无转换流时的退化路径：必须按字节数写，而不是字符数。
  delete (globalThis as { Components?: unknown }).Components;
  const writes: Array<{ text: string; count: number }> = [];
  const connection = createGeckoConnectionForTest(
    {
      isAlive: () => true,
      openInputStream: () => ({ available: () => 0, read: () => '', close: () => undefined }),
      openOutputStream: () => ({ write: () => undefined, close: () => undefined }),
      close: () => undefined,
    },
    { available: () => 0, read: () => '', close: () => undefined },
    {
      write: (text: string, count: number) => {
        writes.push({ text, count });
      },
      close: () => undefined,
    },
  );
  const body = '{"message":"缺少授权头，来自 localhost 不代表已授权"}';
  connection.write(body);

  assert.equal(writes.length, 1);
  const recorded = writes[0];
  assert.ok(recorded);
  assert.equal(
    recorded.count,
    new TextEncoder().encode(body).length,
    '写入计数必须是 UTF-8 字节数',
  );
  assert.ok(recorded.count > body.length, '中文文本的字节数应大于字符数');
});

test('响应写入：有 nsIConverterOutputStream 时走转换流', () => {
  const written: string[] = [];
  const scope = globalThis as { Components?: unknown };
  const previous = scope.Components;
  scope.Components = {
    classes: {
      '@mozilla.org/intl/converter-output-stream;1': {
        createInstance: () => ({
          init: () => undefined,
          writeString: (text: string) => {
            written.push(text);
          },
        }),
      },
    },
    interfaces: { nsIConverterOutputStream: {} },
  };
  try {
    const rawWrites: number[] = [];
    const connection = createGeckoConnectionForTest(
      {
        isAlive: () => true,
        openInputStream: () => ({ available: () => 0, read: () => '', close: () => undefined }),
        openOutputStream: () => ({ write: () => undefined, close: () => undefined }),
        close: () => undefined,
      },
      { available: () => 0, read: () => '', close: () => undefined },
      {
        write: (_text: string, count: number) => {
          rawWrites.push(count);
        },
        close: () => undefined,
      },
    );
    connection.write('中文响应');
    assert.deepEqual(written, ['中文响应'], '应通过转换流写入');
    assert.deepEqual(rawWrites, [], '不应绕过转换流直接写原始流');
  } finally {
    if (previous === undefined) delete scope.Components;
    else scope.Components = previous;
  }
});

test('连接读取：isAlive 为 false 时不提前判定关闭（曾导致约 45% 请求被断开）', async () => {
  const transport = {
    isAlive: () => false,
    openInputStream: () => ({ available: () => 0, read: () => '', close: () => undefined }),
    openOutputStream: () => ({ write: () => undefined, close: () => undefined }),
    close: () => undefined,
  };
  let available = 0;
  const chunks: string[] = [];
  const input = {
    available: () => available,
    read: (count: number) => {
      const text = 'x'.repeat(count);
      chunks.push(text);
      return text;
    },
    close: () => undefined,
  };
  const connection = createGeckoConnectionForTest(transport, input, {
    write: () => undefined,
    close: () => undefined,
  });

  // 第一次读：没有数据、传输层报告 not alive —— 必须返回空串让上层继续等，而不是 null。
  assert.equal(await connection.read(), '');

  // 数据到达后正常读出。
  available = 3;
  assert.equal(await connection.read(), 'xxx');
});

test('连接读取：读流抛错时才视为连接结束', async () => {
  const transport = {
    isAlive: () => true,
    openInputStream: () => ({ available: () => 1, read: () => '', close: () => undefined }),
    openOutputStream: () => ({ write: () => undefined, close: () => undefined }),
    close: () => undefined,
  };
  const connection = createGeckoConnectionForTest(
    transport,
    {
      available: () => 1,
      read: () => {
        throw new Error('stream closed');
      },
      close: () => undefined,
    },
    { write: () => undefined, close: () => undefined },
  );
  assert.equal(await connection.read(), null);
});

test('normalizeLocalPath：只改写 Windows 路径，类 Unix 路径保持原样', () => {
  assert.equal(normalizeLocalPath('E:\\Zotero/paper-enricher/x.json'), 'E:\\Zotero\\paper-enricher\\x.json');
  assert.equal(normalizeLocalPath('C:/Users/a/b.json'), 'C:\\Users\\a\\b.json');
  assert.equal(normalizeLocalPath('/home/user/x.json'), '/home/user/x.json');
  assert.equal(normalizeLocalPath('E:\\Zotero\\paper-enricher\\x.json'), 'E:\\Zotero\\paper-enricher\\x.json');
});

test('Agent 装配：surface 可调用，未配对请求返回结构化未认证错误', async (t) => {
  const { app } = buildAgentApp();
  t.after(async () => {
    await app.stop();
  });
  await app.start();

  const agent = app.agent;
  assert.ok(agent, 'Agent 接入面应已装配');
  assert.equal(typeof agent.runtime.surface.capabilities, 'function');
  assert.equal(typeof agent.runtime.surface.startEnrichment, 'function');
  assert.equal(agent.contribution.moduleId, 'agent');
  assert.equal(agent.menuItems.length, 1);
  assert.deepEqual(
    agent.menuItems.map((item) => item.id),
    ['agent.panel'],
  );

  // 未配对：HTTP 层必须拒绝，且返回 JSON-RPC 结构化错误。
  const response = await agent.endpoint.handle({
    method: 'POST',
    path: '/mcp',
    headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(response.status, 401);
  const payload = JSON.parse(response.body) as {
    error: { code: number; message: string; data: { code: string } };
  };
  assert.equal(payload.error.data.code, 'unauthenticated');
  assert.match(payload.error.message, /配对|凭据/);
});

test('Agent 权限：缺少 fill_missing 时返回 unauthorized，不发任何写入', async (t) => {
  const { app, zotero } = buildAgentApp({
    items: [
      {
        key: 'AG1',
        fields: { title: '权限测试论文', DOI: '10.1234/perm', date: '2020-01-01', abstractNote: '' },
        creators: [{ firstName: 'A', lastName: 'Author', creatorType: 'author' }],
      },
    ],
    http: crossrefHandler('10.1234/perm', 'An abstract that is long enough to be written by the enrichment port.'),
  });
  t.after(async () => {
    await app.stop();
  });
  await app.start();

  const surface = app.agent?.runtime.surface;
  assert.ok(surface);
  const readOnly = clientIdentity({ permissions: ['read'] });
  await assert.rejects(
    () =>
      surface.startEnrichment(
        readOnly,
        {
          requestId: 'perm-1',
          snapshotId: null,
          items: [{ libraryId: 1, itemKey: 'AG1' }],
          fields: ['abstract'],
          strategy: 'fill_missing',
          dryRun: false,
        },
        makeContext(),
      ),
    (error: unknown) => {
      const agentError = (error as { agentError?: { code: string; message: string } }).agentError;
      assert.ok(agentError, '必须是结构化 AgentError');
      assert.equal(agentError?.code, 'unauthorized');
      assert.match(agentError?.message ?? '', /fill_missing/);
      return true;
    },
  );
  assert.equal(zotero.findItem('AG1')?.saveCount, 0, '无权限时不得发生写入');
  assert.equal(zotero.httpCalls.length, 0, '无权限时不得发起网络请求');
});

test('Agent 端点：start 后监听随机端口并写发现文件，stop 后关闭并删除', async (t) => {
  const { app, socketFactory, discovery } = buildAgentApp();
  await app.start();
  t.after(async () => {
    await app.stop();
  });

  const agent = app.agent;
  assert.ok(agent);
  const status = await agent.status();
  assert.equal(status.running, true);
  assert.equal(status.port, PORT);
  assert.equal(status.url, `http://127.0.0.1:${PORT}/mcp`);
  assert.equal(status.discoveryPath, DISCOVERY_PATH);
  assert.equal(status.pairedClients, 0);

  // 绑定必须是回环 + 随机端口（port: 0），不能写死 8080。
  assert.deepEqual(socketFactory.binds, [{ port: 0, loopbackOnly: true }]);

  const written = discovery.files.get(DISCOVERY_PATH);
  assert.ok(written, '必须写出发现文件');
  const info = JSON.parse(written) as {
    service: string;
    port: number;
    url: string;
    path: string;
    note: string;
  };
  assert.equal(info.service, 'zotero-paper-enricher-agent');
  assert.equal(info.port, PORT);
  assert.equal(info.url, `http://127.0.0.1:${PORT}/mcp`);
  assert.equal(info.path, '/mcp');
  assert.match(info.note, /8080|23119/, '发现文件应说明与其它端口无关');

  await app.stop();
  const stopped = await agent.status();
  assert.equal(stopped.running, false);
  assert.equal(stopped.port, null);
  assert.equal(socketFactory.last()?.closed, true, '停止时必须关闭监听 socket');
  assert.equal(discovery.files.has(DISCOVERY_PATH), false, '停止时必须删除发现文件');
  assert.ok(discovery.removed.includes(DISCOVERY_PATH));
});

test('Agent 端点：通过 socket 收到请求并写回 HTTP 响应（配对环境提示）', async (t) => {
  const { app, socketFactory } = buildAgentApp();
  await app.start();
  t.after(async () => {
    await app.stop();
  });
  const socket = socketFactory.last();
  assert.ok(socket);

  const connection = socket.connect([
    httpRequestWire({ method: 'GET', path: '/health', body: null }),
  ]);
  await flush();

  assert.equal(connection.written.length, 1, '每个连接必须写回一次响应');
  const response = parseHttpResponse(connection.written[0] ?? '');
  assert.ok(response);
  assert.equal(response.status, 200);
  assert.equal(response.headers.connection, 'close');
  assert.ok(response.body.includes('zotero-paper-enricher-agent'));
  assert.equal(connection.closed, true, '响应后必须关闭连接');
});

test('Agent 端点：Host 非回环时拒绝', async (t) => {
  const { app } = buildAgentApp();
  await app.start();
  t.after(async () => {
    await app.stop();
  });
  const agent = app.agent;
  assert.ok(agent);
  const response = await agent.endpoint.handle({
    method: 'GET',
    path: '/health',
    headers: { host: 'evil.example.com' },
    body: null,
  });
  assert.equal(response.status, 403);
});

test('Agent 重启恢复：上次 running 的任务在启动后标为 cancelled + process_restart', async (t) => {
  const { app } = buildAgentApp();
  t.after(async () => {
    await app.stop();
  });
  const agent = app.agent;
  assert.ok(agent);

  const record: AgentJobRecord = {
    jobId: 'job-restart-1',
    clientId: 'client-old',
    instanceId: 'pe-test-instance',
    requestId: 'old-request',
    idempotencyKey: 'agent:client-old:pe-test-instance:old-request',
    fingerprint: 'fingerprint-old',
    kind: 'enrichment',
    fields: ['abstract'],
    items: [
      {
        item: { libraryId: 1, itemKey: 'AG1' },
        status: 'running',
        provider: null,
        errors: [],
        note: null,
      },
      {
        item: { libraryId: 1, itemKey: 'AG2' },
        status: 'success',
        provider: 'crossref',
        errors: [],
        note: '已完成',
      },
    ],
    status: 'running',
    progress: { total: 2, completed: 1, succeeded: 1, failed: 0, skipped: 0, currentLabel: 'AG1' },
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:01.000Z',
    finishedAt: null,
    dryRun: false,
    skippedCount: 0,
    interruption: null,
    sourceJobId: null,
    auditDegraded: false,
  };
  await agent.runtime.jobs.save(record);

  await app.start();

  // 回收改为启动之后在空闲时做（启动路径不再同步读整份存储），这里等它完成。
  const read = () => agent.runtime.jobs.get('job-restart-1');
  let recovered = await read();
  for (let attempt = 0; attempt < 100 && recovered?.status !== 'cancelled'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    recovered = await read();
  }
  assert.ok(recovered);
  assert.equal(recovered.status, 'cancelled');
  assert.equal(recovered.interruption?.reason, 'process_restart');
  assert.equal(recovered.finishedAt, FIXED_NOW);
  assert.equal(recovered.items[0]?.status, 'cancelled');
  assert.match(recovered.items[0]?.note ?? '', /进程重启/);
  // 已完成项必须保持原状，不能被"恢复"覆盖。
  assert.equal(recovered.items[1]?.status, 'success');
});

test('Agent 审计同源：写入后 UI 的 storage.history 能看到同一条记录', async (t) => {
  const abstractText =
    'This test verifies that an agent-triggered abstract write appears in the same history the user interface reads.';
  const { app, zotero } = buildAgentApp({
    items: [
      {
        key: 'AG1',
        fields: { title: '审计同源论文', DOI: '10.1234/audit', date: '2020-01-01', abstractNote: '' },
        creators: [{ firstName: 'A', lastName: 'Author', creatorType: 'author' }],
      },
    ],
    http: crossrefHandler('10.1234/audit', abstractText),
  });
  await app.start();
  t.after(async () => {
    await app.stop();
  });

  const agent = app.agent;
  assert.ok(agent);
  const paired = await agent.pairClient('同源测试客户端');
  assert.equal(paired.ok, true);
  assert.ok(paired.token, '配对成功时必须返回一次性凭据');
  const client = await agent.runtime.auth.authenticate(paired.token);
  assert.ok(client);

  const ctx = makeContext();
  const accepted = await agent.runtime.surface.startEnrichment(
    client,
    {
      requestId: 'audit-1',
      snapshotId: null,
      items: [{ libraryId: 1, itemKey: 'AG1' }],
      fields: ['abstract'],
      strategy: 'fill_missing',
      dryRun: false,
    },
    ctx,
  );
  assert.equal(accepted.status, 'success', accepted.note ?? accepted.error?.message ?? '');
  assert.ok(accepted.value);
  await agent.runtime.whenIdle();

  const job = await agent.runtime.surface.getJob(client, accepted.value.jobId, ctx);
  assert.equal(job.status, 'success');
  assert.equal(job.value?.items[0]?.status, 'success', job.value?.items[0]?.note ?? '');

  // 用户界面读的就是这边：同一个 storage.history(item)。
  const history = await app.services.storage.history({ libraryId: 1, itemKey: 'AG1' }, ctx);
  assert.equal(history.status, 'success');
  const entries = history.value ?? [];
  // ① storage 自己的字段写入记录（同一 backend）。
  const writeEntry = entries.find((entry) => entry.field === 'abstractNote' && entry.action !== 'agent:item_changed');
  assert.ok(writeEntry, `history 缺少摘要写入记录：${JSON.stringify(entries)}`);
  // ② Agent 归属的记录：由审计端口写进同一个 history scope（带 clientId）。
  const agentEntry = entries.find((entry) => entry.action === 'agent:item_changed');
  assert.ok(agentEntry, 'history 应包含 agent:item_changed 事件');
  assert.equal(agentEntry?.actor, 'agent');
  assert.equal(agentEntry?.clientId, client?.clientId);
  assert.equal(agentEntry?.operationId, changesOperationId(entries));

  // 审计查询也来自同一份数据：能按 clientId 查到事件与变更。
  const events = await agent.runtime.surface.queryActivity(
    client,
    {
      clientId: null,
      jobId: accepted.value.jobId,
      operationId: null,
      item: null,
      since: null,
      until: null,
      kinds: [],
      cursor: null,
      limit: 50,
    },
    ctx,
  );
  assert.equal(events.status, 'success');
  const kinds = (events.value?.items ?? []).map((event) => event.kind);
  assert.ok(kinds.includes('request_accepted'));
  assert.ok(kinds.includes('item_changed'));

  const changes = await agent.runtime.surface.getChanges(
    client,
    {
      clientId: null,
      jobId: accepted.value.jobId,
      operationId: null,
      item: null,
      since: null,
      until: null,
      kinds: [],
      cursor: null,
      limit: 50,
    },
    ctx,
  );
  assert.equal(changes.status, 'success');
  assert.equal(changes.value?.items.length, 1);
  assert.equal(changes.value?.items[0]?.field, 'abstractNote');
  assert.ok(changes.value?.items[0]?.undoToken, '变更记录应带撤销令牌');

  // 写入确实落到条目上，且只写了一次。
  assert.equal((zotero.findItem('AG1')?.getField('abstractNote') ?? '').includes('agent-triggered'), true);
});

test('Agent 关闭：stop 后端点不再接受新请求（已配对凭据保留）', async (t) => {
  const { app, discovery } = buildAgentApp();
  await app.start();
  t.after(async () => {
    await app.stop();
  });
  const agent = app.agent;
  assert.ok(agent);
  const paired = await agent.pairClient('关闭测试');
  assert.equal(paired.ok, true);

  await agent.stop();
  assert.equal(discovery.files.size, 0);
  await assert.rejects(() => agent.handleRequest({ method: 'POST', path: '/mcp', headers: {}, body: null }));
  // 凭据本身保留（撤销由用户显式操作）：停止服务不等于撤销配对。
  const stillPaired = await agent.runtime.auth.authenticate(paired.token);
  assert.ok(stillPaired, '停止端点不应删除已配对凭据');
  assert.equal(stillPaired?.clientId, paired.clientId);
});
