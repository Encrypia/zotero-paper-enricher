/**
 * 「AI 接入」窗口使用的面板接口。
 *
 * 窗口脚本只依赖这里的类型；真实实现由 `integration.ts` 提供，
 * 内部走 13 的 Agent 运行时与凭据库，窗口本身不直接碰 socket 或 prefs。
 */

export interface AgentPanelClient {
  clientId: string;
  displayName: string;
}

export interface AgentPanelActivity {
  at: string;
  kind: string;
  summary: string;
}

export interface AgentPanelSnapshot {
  /** 设置里的开关（用户是否允许外部接入）。 */
  enabled: boolean;
  /** 端点是否真的在监听。 */
  running: boolean;
  url: string | null;
  /** 未监听时的原因，可直接展示。 */
  reason: string | null;
  discoveryPath: string | null;
  instanceId: string;
  protocol: string;
  auditMode: string;
  clients: AgentPanelClient[];
  activity: AgentPanelActivity[];
}

export interface AgentPairResult {
  ok: boolean;
  clientId: string | null;
  token: string | null;
  expiresAt: string | null;
  error: string | null;
}

export interface AgentPanelApi {
  readSnapshot(): Promise<AgentPanelSnapshot>;
  isEnabled(): Promise<boolean>;
  /** 写回 prefs 并立即启停端点（不需要重启 Zotero）。 */
  setEnabled(enabled: boolean): Promise<AgentPanelSnapshot>;
  pair(displayName: string): Promise<AgentPairResult>;
  revokeClient(clientId: string): Promise<boolean>;
}
