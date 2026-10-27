import { currentWindow, type DomElement } from '../../ui/dom/dom-types.js';
import type { AgentPanelSnapshot, AgentPanelApi } from '../agent/panel.js';

/**
 * 「AI 接入」窗口脚本。
 *
 * 12 侧只做渲染与按钮绑定；状态、配对、撤销都由 `AgentPanelApi` 提供
 * （内部走 13 的 AgentSurface 与系统凭据库）。
 */

interface AgentWindowArgs {
  panel?: AgentPanelApi;
}

const win = currentWindow();
const doc = win?.document;
const args = (win?.arguments?.[0] as AgentWindowArgs | undefined) ?? null;
const panel = args?.panel ?? null;

const el = (id: string): DomElement | null => doc?.getElementById(id) ?? null;

const READ_TIMEOUT_MS = 5000;

/** 最近一次读到的快照：复制配置时要用到端点地址。 */
let lastSnapshot: AgentPanelSnapshot | null = null;

/** 脚本加载成功的可见证据：卡住时能区分"脚本没跑"和"数据没来"。 */
if (doc) setText('agent-state', '正在读取状态…');

function setText(id: string, text: string): void {
  const node = el(id);
  if (node) node.textContent = text;
}

function renderState(snapshot: AgentPanelSnapshot): void {
  const state = el('agent-state');
  if (state) {
    state.className = `state ${snapshot.running ? 'state-on' : snapshot.reason ? 'state-error' : 'state-off'}`;
    state.textContent = snapshot.running
      ? `已开启：${snapshot.url ?? ''}`
      : `未开启${snapshot.reason ? `：${snapshot.reason}` : ''}`;
  }
  const toggle = el('btn-toggle');
  if (toggle) toggle.textContent = snapshot.enabled ? '关闭接入' : '开启接入';

  const details = el('agent-details');
  if (details) {
    details.replaceChildren();
    const pairs: Array<[string, string]> = [
      ['状态', snapshot.running ? '监听中' : '未监听'],
      ['地址', snapshot.url ?? '—'],
      ['发现文件', snapshot.discoveryPath ?? '—'],
      ['服务标识', 'zotero-paper-enricher-agent'],
      ['实例', snapshot.instanceId],
      ['协议', snapshot.protocol],
      ['设置里的开关', snapshot.enabled ? '已启用' : '已关闭'],
      ['审计', snapshot.auditMode],
    ];
    for (const [key, value] of pairs) {
      const dt = doc?.createElement('dt');
      const dd = doc?.createElement('dd');
      if (dt && dd) {
        dt.textContent = key;
        dd.textContent = value;
        details.append(dt, dd);
      }
    }
  }

  const list = el('agent-clients');
  if (list) {
    list.replaceChildren();
    if (!snapshot.clients.length) {
      const li = doc?.createElement('li');
      if (li) {
        li.className = 'muted';
        li.textContent = '（尚未配对）';
        list.append(li);
      }
    }
    for (const client of snapshot.clients) {
      const li = doc?.createElement('li');
      const label = doc?.createElement('span');
      if (!li || !label) continue;
      label.textContent = `${client.displayName || '（未命名）'} · ${client.clientId}`;
      const revoke = doc?.createElement('button');
      if (revoke) {
        revoke.setAttribute('type', 'button');
        revoke.className = 'danger';
        revoke.textContent = '撤销';
        revoke.addEventListener('click', () => {
          void (async () => {
            const ok = await panel?.revokeClient(client.clientId);
            if (!ok) setText('agent-state', '撤销失败，请刷新后重试');
            await refresh();
          })();
        });
        li.append(label, revoke);
      } else {
        li.append(label);
      }
      list.append(li);
    }
  }

  const log = el('agent-log');
  if (log) {
    log.textContent = snapshot.activity.length
      ? snapshot.activity.map((line) => `${line.at}  ${line.kind}  ${line.summary}`).join('\n')
      : '（暂无记录）';
  }
}

async function refresh(): Promise<void> {
  if (!panel) {
    setText('agent-state', '缺少 Agent 接入参数，请从「工具 → AI 接入」再次打开。');
    return;
  }
  setText('agent-state', '正在读取状态…');
  try {
    const snapshot = await withTimeout(panel.readSnapshot(), READ_TIMEOUT_MS);
    if (!snapshot) {
      setText(
        'agent-state',
        `读取状态超时（${READ_TIMEOUT_MS / 1000} 秒）。端点在后台仍可能正常；可点「刷新」重试，或查看 Zotero 调试输出。`,
      );
      return;
    }
    renderState(snapshot);
    lastSnapshot = snapshot;
  } catch (error) {
    setText('agent-state', `读取状态失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 超时兜底：绝不让窗口停在"正在读取"，否则用户无法判断是慢还是坏了。 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), ms);
    }),
  ]);
}

function bind(): void {
  // 绑定成功本身就是可观测证据：按钮没反应时能区分"没绑上"和"执行失败"。
  const buttons = ['btn-toggle', 'btn-pair', 'btn-refresh', 'btn-copy-token'].filter((id) => el(id) !== null);
  debugLog(`[paper-enricher] AI 接入窗口已绑定按钮: ${buttons.join(', ') || '（无）'}`);
  if (buttons.length < 3) {
    report(`界面元素缺失，只找到 ${buttons.length} 个按钮；请重新安装插件`, true);
  }

  el('btn-refresh')?.addEventListener('click', () => {
    run('刷新', async () => {
      await refresh();
      report(`已刷新 ${new Date().toLocaleTimeString()}`);
    });
  });

  el('btn-toggle')?.addEventListener('click', () => {
    run('切换接入', async () => {
      if (!panel) return;
      const next = !(await panel.isEnabled());
      await panel.setEnabled(next);
      await refresh();
      report(next ? '已开启接入' : '已关闭接入');
    });
  });

  el('btn-pair')?.addEventListener('click', () => {
    run('生成配对码', async () => {
      if (!panel) return;
      report('正在生成配对码…');
      const result = await panel.pair('AI 接入客户端');
      const box = el('agent-pairing');
      if (!result.ok) {
        if (box) box.hidden = true;
        throw new Error(result.error ?? '未知错误');
      }
      if (box) box.hidden = false;
      setText('agent-pairing-client', result.clientId ?? '—');
      setText('agent-pairing-token', result.token ?? '—');
      setText('agent-pairing-expiry', result.expiresAt ?? '—');
      await refresh();
      report('配对成功，凭据只显示这一次；点「复制凭据」或手动选中「凭据」那一行');
    });
  });

  el('btn-copy-token')?.addEventListener('click', () => {
    run('复制凭据', async () => {
      copyToClipboard(requireToken());
      report('凭据已复制到剪贴板');
    });
  });

  el('btn-copy-config')?.addEventListener('click', () => {
    run('复制接入配置', async () => {
      const url = lastSnapshot?.url;
      if (!url) throw new Error('端点未开启，先点「开启接入」');
      copyToClipboard(buildConfigText(url, requireToken()));
      report('接入配置已复制：可直接粘贴给 Agent 客户端');
    });
  });
}

function requireToken(): string {
  const token = el('agent-pairing-token')?.textContent?.trim() ?? '';
  if (!token || token === '—') throw new Error('还没有生成凭据，请先点「生成配对码」');
  return token;
}

/**
 * 生成可直接粘贴的接入配置。
 * 同时给出 JSON 片段与要点说明：不同客户端配置格式不同，但都需要 url + 认证头。
 */
function buildConfigText(url: string, token: string): string {
  const snippet = JSON.stringify(
    {
      mcpServers: {
        'zotero-paper-enricher': {
          type: 'http',
          url,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
  return [
    '# Zotero Paper Enricher — MCP 接入配置（Streamable HTTP）',
    `# 端点：${url}`,
    '# 端口是随机的，重启 Zotero 后可能变化，以本窗口显示为准。',
    '# 凭据只签发一次；粘贴到客户端配置后请勿再转发或提交到仓库。',
    '',
    snippet,
    '',
    '# 客户端需要有 Streamable HTTP 类型的 MCP 支持；仅支持 stdio 的客户端接不了。',
    '# 可用工具（tools/list）：',
    '#   get_capabilities, get_selection, search_items, get_items, start_enrichment,',
    '#   get_job, cancel_job, retry_failed, query_activity, get_changes,',
    '#   get_abstract, get_text_chunks',
    '# 未实现（会标为不可用）：revert_operation',
  ].join('\n');
}

/**
 * 复制到剪贴板。插件沙箱里没有 navigator.clipboard，走 Gecko 的 nsIClipboardHelper。
 * 失败时抛错，由 run() 显示出来，不静默失败。
 */
function copyToClipboard(text: string): void {
  const components = (globalThis as {
    Components?: {
      classes: Record<string, { getService(iface: unknown): unknown }>;
      interfaces: Record<string, unknown>;
    };
  }).Components;
  const helperClass = components?.classes['@mozilla.org/widget/clipboardhelper;1'];
  if (!helperClass) throw new Error('剪贴板服务不可用，请手动选中「凭据」那一行复制');
  const helper = helperClass.getService(components.interfaces['nsIClipboardHelper']) as {
    copyString(value: string): void;
  };
  helper.copyString(text);
}

/**
 * 按钮回调统一入口：任何异常都显示出来并写进 Zotero 调试输出。
 * 之前没有这层，异步失败会静默消失，界面看起来就是"点了没反应"。
 */
function run(label: string, task: () => Promise<void>): void {
  void task().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    report(`${label}失败：${message}`, true);
    debugLog(`[paper-enricher] ${label}失败: ${message}`);
  });
}

function report(message: string, isError = false): void {
  const node = el('agent-feedback');
  if (!node) return;
  node.textContent = message;
  node.className = isError ? 'feedback feedback-error' : 'feedback';
}

function debugLog(message: string): void {
  const zotero = (globalThis as { Zotero?: { debug?(value: string): void; logError?(value: unknown): void } }).Zotero;
  try {
    zotero?.debug?.(message);
  } catch {
    // 调试输出不可用不影响界面。
  }
}

bind();
void refresh();
