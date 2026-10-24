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
  el('btn-refresh')?.addEventListener('click', () => {
    void refresh();
  });

  el('btn-toggle')?.addEventListener('click', () => {
    void (async () => {
      if (!panel) return;
      const next = !(await panel.isEnabled());
      await panel.setEnabled(next);
      await refresh();
    })();
  });

  el('btn-pair')?.addEventListener('click', () => {
    void (async () => {
      if (!panel) return;
      const result = await panel.pair('AI 接入客户端');
      const box = el('agent-pairing');
      if (!result.ok) {
        setText('agent-state', `配对失败：${result.error ?? '未知错误'}`);
        if (box) box.hidden = true;
        return;
      }
      if (box) box.hidden = false;
      setText('agent-pairing-client', result.clientId ?? '—');
      setText('agent-pairing-token', result.token ?? '—');
      setText('agent-pairing-expiry', result.expiresAt ?? '—');
      await refresh();
    })();
  });
}

bind();
void refresh();
