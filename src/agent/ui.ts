import type { UiContribution } from '../contracts/agent.js';
import type { AgentRuntimeConfig } from './types.js';

/**
 * UI 贡献描述符。
 *
 * 13 只导出描述，不渲染界面、不注册菜单：
 * - 设置区块由 11 渲染；
 * - 菜单项由 12 注册到 Zotero 菜单。
 *
 * 开关语义：只控制外部 Agent 接入，不影响插件自身的 AI 调用。
 */
export function createAgentUiContribution(config: AgentRuntimeConfig): UiContribution {
  return {
    moduleId: 'agent',
    menuItems: [
      {
        id: 'agent.pairing-code',
        label: '生成 Agent 配对码',
        contexts: ['tools'],
        order: 40,
        enabled: true,
      },
      {
        id: 'agent.status',
        label: 'Agent 接入状态',
        contexts: ['tools'],
        order: 41,
        enabled: true,
      },
      {
        id: 'agent.revoke',
        label: '撤销 Agent 配对',
        contexts: ['tools'],
        order: 42,
        enabled: true,
      },
    ],
    settingsSections: [
      {
        id: 'agent.access',
        moduleId: 'agent',
        title: 'Agent 接入（本机 HTTP / MCP）',
        description:
          '只影响外部 Agent 的接入；插件自身的 AI 调用不受此开关控制。仅监听回环地址，必须配对后才可调用。',
        fields: [
          {
            key: 'enabled',
            label: '启用本机 Agent 接入',
            type: 'boolean',
            options: [],
            defaultValue: true,
            help: '关闭后停止本机端点，已配对凭据保留但不可用。',
          },
          {
            key: 'allowAuditSkip',
            label: '审计不可写时允许继续',
            type: 'boolean',
            options: [],
            defaultValue: false,
            help:
              '默认阻止新的写入任务。只有用户显式开启后，Agent 请求才会在审计失败时继续，并把结果标为待核查。',
          },
          {
            key: 'auditRetentionDays',
            label: '审计记录保留天数',
            type: 'number',
            options: [],
            defaultValue: config.limits.auditRetentionDays,
            help: '与用户界面共用同一份操作记录；此处只声明保留期，实际清理由存储层执行。',
          },
          {
            key: 'maxItemsPerRequest',
            label: '单次补缺条目上限',
            type: 'number',
            options: [],
            defaultValue: config.limits.maxItemsPerRequest,
            help: '超过上限的请求会被拒绝，不会自动截断。',
          },
          {
            key: 'selectionSnapshotTtlMinutes',
            label: '选择快照有效期（分钟）',
            type: 'number',
            options: [],
            defaultValue: Math.round(config.limits.selectionSnapshotTtlMs / 60_000),
            help: '过期后 Agent 必须重新获取选择，不会静默重读。',
          },
          {
            key: 'autoApprovePairing',
            label: '自动同意外部程序接入（不再弹框）',
            type: 'boolean',
            options: [],
            defaultValue: false,
            help:
              '在确认框里勾选「以后自动同意」会自动打开此项。关掉后，下次外部程序申请接入时**重新弹框**让你手动同意；' +
              '开着时任何本机程序都能自行接入，请只在你信任本机环境时保留。已签发的凭据可在「AI 接入」窗口撤销。',
          },
        ],
      },
    ],
  };
}
