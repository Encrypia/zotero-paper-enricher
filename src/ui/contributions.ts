import { MODULE_TITLES, UI_MODULE_IDS, type UiModuleId } from './settings-state.js';

/**
 * 入口与设置区块描述符。
 *
 * 本文件只导出数据，不注册任何 Zotero 接口、不修改根入口；
 * 菜单注册、窗口打开与设置页创建由 12 集成任务完成。
 */
export type UiWindowKind = 'scan' | 'ai' | 'recommend' | 'settings' | 'journals' | 'topJournals';

/** 右键上下文：文献条目或收藏夹。两个上下文都提供三个入口。 */
export type MenuContext = 'item' | 'collection';

export interface MenuContribution {
  id: string;
  label: string;
  window: UiWindowKind;
  contexts: readonly MenuContext[];
  /** 排序提示，越小越靠前。 */
  order: number;
  /** 进入窗口时的范围语义；两个上下文都由接线层解析条目。 */
  scopeFrom: 'context';
  description: string;
}

export const MENU_CONTRIBUTIONS: readonly MenuContribution[] = [
  {
    id: 'pe-scan-menu',
    label: '条目信息补全',
    window: 'scan',
    contexts: ['item', 'collection'],
    order: 10,
    scopeFrom: 'context',
    description:
      '文献右键：所选条目；收藏夹右键：该收藏夹（可选含子收藏夹）。窗口内先扫描缺口，再预览与执行。',
  },
  {
    id: 'pe-ai-menu',
    label: 'AI总结',
    window: 'ai',
    contexts: ['item', 'collection'],
    order: 20,
    scopeFrom: 'context',
    description: '同一文献列表批量生成；发送前必须预览材料并确认，新词进入容器按容量暂停。',
  },
  {
    id: 'pe-recommend-menu',
    label: '引文网络发现',
    window: 'recommend',
    contexts: ['item', 'collection'],
    order: 30,
    scopeFrom: 'context',
    description:
      '文献右键以所选条目为种子；收藏夹右键以收藏夹内文献为种子。只排除选中的那几篇，结果按状态标色。',
  },
];

export function menuItemsFor(context: MenuContext): MenuContribution[] {
  return MENU_CONTRIBUTIONS.filter((item) => item.contexts.includes(context)).sort((a, b) => a.order - b.order);
}

/** 工具菜单里的设置入口。设置已迁到 Zotero 首选项，这里不再重复。 */
export const TOOLS_MENU_CONTRIBUTIONS: readonly MenuContribution[] = [];

export interface WindowDescriptor {
  kind: UiWindowKind;
  id: string;
  title: string;
  /** 建议的内容路径；最终打包路径由 12 决定。 */
  contentPath: string;
  scriptPath: string;
  width: number;
  height: number;
  resizable: boolean;
}

export const WINDOW_DESCRIPTORS: Readonly<Record<UiWindowKind, WindowDescriptor>> = {
  scan: {
    kind: 'scan',
    id: 'pe-scan-window',
    title: '条目信息补全',
    contentPath: 'content/scan.xhtml',
    scriptPath: 'content/scan-window.js',
    width: 980,
    height: 720,
    resizable: true,
  },
  ai: {
    kind: 'ai',
    id: 'pe-ai-window',
    title: 'AI总结',
    contentPath: 'content/ai.xhtml',
    scriptPath: 'content/ai-window.js',
    width: 920,
    height: 700,
    resizable: true,
  },
  recommend: {
    kind: 'recommend',
    id: 'pe-recommend-window',
    title: '引文网络发现',
    contentPath: 'content/recommend.xhtml',
    scriptPath: 'content/recommend-window.js',
    width: 1200,
    height: 800,
    resizable: true,
  },
  settings: {
    kind: 'settings',
    id: 'pe-settings-window',
    title: '论文补全设置',
    contentPath: 'content/settings.xhtml',
    scriptPath: 'content/settings-window.js',
    width: 900,
    height: 720,
    resizable: true,
  },
  journals: {
    kind: 'journals',
    id: 'pe-journals-window',
    title: '期刊信息',
    contentPath: 'content/journals.xhtml',
    scriptPath: 'content/journals-window.js',
    width: 900,
    height: 660,
    resizable: true,
  },
  topJournals: {
    kind: 'topJournals',
    id: 'pe-top-journals-window',
    title: 'Top 期刊名单',
    contentPath: 'content/top-journals.xhtml',
    scriptPath: 'content/top-journals-window.js',
    width: 720,
    height: 620,
    resizable: true,
  },
};

export type SettingsSectionKind = 'module' | 'list' | 'number' | 'template' | 'ai';

export interface SettingsSectionContribution {
  id: string;
  title: string;
  kind: SettingsSectionKind;
  /** 模块型区块对应的设置模块 id；其他类型为 null。 */
  moduleId: UiModuleId | null;
  order: number;
  description: string;
}

const MODULE_DESCRIPTIONS: Readonly<Record<UiModuleId, string>> = {
  abstract: '逐来源开关与顺序；只有空摘要才写入，已有内容保留。',
  fulltext: '本地附件优先；插件不托管附件，只报告可用来源。',
  citations: '一跳有向边；不同来源的计数分别保留。',
  metrics: 'Top 三态、分区模板与独立 IF 字段。',
  affiliation: '机构与国家成对展示；手动修改后不会被重新抓取覆盖。',
};

export const SETTINGS_SECTIONS: readonly SettingsSectionContribution[] = [
  ...UI_MODULE_IDS.map((moduleId, index) => ({
    id: `module-${moduleId}`,
    title: MODULE_TITLES[moduleId],
    kind: 'module' as const,
    moduleId,
    order: index * 10,
    description: MODULE_DESCRIPTIONS[moduleId],
  })),
  {
    id: 'top-journal-list',
    title: 'Top 期刊名单',
    kind: 'list',
    moduleId: null,
    order: 100,
    description: '与外部标记合并；用户移除优先。每行一个期刊名或 ISSN。',
  },
  {
    id: 'journal-aliases',
    title: '期刊别名表',
    kind: 'list',
    moduleId: null,
    order: 110,
    description: '每行“别名 => 规范名”；只用于匹配辅助，不改变原始记录。',
  },
  {
    id: 'new-term-container',
    title: '新词容器容量',
    kind: 'number',
    moduleId: null,
    order: 120,
    description: '达到容量即暂停 AI 批次，避免悄悄丢弃新词。',
  },
  {
    id: 'recommend-batch',
    title: '每批推荐数量',
    kind: 'number',
    moduleId: null,
    order: 130,
    description: '“开始推荐”一次取回并显示的数量，默认 5。',
  },
  {
    id: 'ai-config',
    title: 'AI 配置',
    kind: 'ai',
    moduleId: null,
    order: 140,
    description: '接口地址、模型、超时与并发；密钥只保存 credentialRef 引用并遮蔽显示。',
  },
  {
    id: 'usage-limit',
    title: '用量上限',
    kind: 'number',
    moduleId: null,
    order: 150,
    description: '单批材料字符上限；超过时拒绝生成材料预览。',
  },
];

export function settingsSectionsSorted(): SettingsSectionContribution[] {
  return [...SETTINGS_SECTIONS].sort((a, b) => a.order - b.order);
}
