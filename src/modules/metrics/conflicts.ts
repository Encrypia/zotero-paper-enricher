import type { MetricSystem } from '../../contracts/metrics.js';

/**
 * 既有字段占用检测与迁移预览。
 *
 * 本模块只读调用方传入的字段快照：不读取其他插件私有库、不迁移、不禁用任何插件，
 * 也绝不写 `libraryCatalog` / `callNumber`（指标存自己的表，写完由 storage 负责）。
 */
export const METRICS_FORBIDDEN_ITEM_FIELDS = ['libraryCatalog', 'callNumber'] as const;

export type ForbiddenItemField = (typeof METRICS_FORBIDDEN_ITEM_FIELDS)[number];

export interface ItemFieldSnapshot {
  itemKey: string;
  libraryCatalog: string | null;
  callNumber: string | null;
}

export interface FieldConflict {
  itemKey: string;
  field: ForbiddenItemField;
  currentValue: string;
  advice: string;
}

export interface FieldConflictReport {
  conflicts: FieldConflict[];
  summary: string;
  /** 本报告不包含任何写入动作。 */
  writes: readonly [];
}

export function detectFieldConflicts(items: readonly ItemFieldSnapshot[]): FieldConflictReport {
  const conflicts: FieldConflict[] = [];
  for (const item of items) {
    if (item.libraryCatalog && item.libraryCatalog.trim()) {
      conflicts.push({
        itemKey: item.itemKey,
        field: 'libraryCatalog',
        currentValue: item.libraryCatalog,
        advice: '已有 libraryCatalog 值（可能来自 Zotero IF / Style 等插件）；本插件不覆盖、不迁移，仅提示冲突',
      });
    }
    if (item.callNumber && item.callNumber.trim()) {
      conflicts.push({
        itemKey: item.itemKey,
        field: 'callNumber',
        currentValue: item.callNumber,
        advice: '已有 callNumber 值；本插件不写入该字段',
      });
    }
  }
  const itemCount = new Set(conflicts.map((conflict) => conflict.itemKey)).size;
  const summary = conflicts.length
    ? `检测到 ${itemCount} 个条目的 ${conflicts.length} 处 libraryCatalog/callNumber 占用；本插件不会修改这些字段`
    : '未检测到 libraryCatalog / callNumber 占用';
  return { conflicts, summary, writes: [] };
}

export interface MetricsMigrationInput {
  /** 由调用方检测到的既有数据来源名称（例如 Zotero IF、Style）。本模块不自行探测。 */
  detectedOwners?: readonly string[];
  localTableRowCount?: number;
  existingRecords?: readonly { system: MetricSystem; metricYear: number | null }[];
}

export interface MetricsMigrationPlan {
  preview: string[];
  steps: string[];
  autoDisableOtherPlugins: false;
  writesItemFields: false;
  writesLibraryCatalog: false;
  writesCallNumber: false;
  requiresUserConfirmation: true;
}

/** 迁移/去重建议：只给预览，不执行任何写入，也不停用其他插件。 */
export function planMetricsMigration(input: MetricsMigrationInput = {}): MetricsMigrationPlan {
  const owners = input.detectedOwners ?? [];
  const existing = input.existingRecords ?? [];
  const bySystem = new Map<MetricSystem, number[]>();
  for (const record of existing) {
    if (record.metricYear === null) continue;
    const years = bySystem.get(record.system) ?? [];
    years.push(record.metricYear);
    bySystem.set(record.system, years);
  }

  const preview: string[] = [];
  if (owners.length) {
    preview.push(`检测到既有数据来源：${owners.join('、')}；仅提示冲突，不迁移、不停用`);
  }
  for (const [system, years] of bySystem) {
    const latest = Math.max(...years);
    preview.push(`${system}：保留最新年份 ${latest}，其余年份保留为历史记录，不覆盖、不相加`);
  }
  if (input.localTableRowCount !== undefined) {
    preview.push(`本地指标表可提供 ${input.localTableRowCount} 条记录，导入后在界面预览再确认`);
  }
  if (!preview.length) preview.push('没有可迁移的指标数据；不影响现有条目字段');

  return {
    preview,
    steps: [
      '导入本地指标表或配置来源，先看预览确认匹配结果',
      '按 ISSN 优先匹配；仅刊名匹配的结果标记为不确定，需人工复核',
      '同刊同体系多年份保留最新年份用于显示，历史记录保留',
      '不同体系与不同学科保持独立记录，不合并成“综合 Q1”',
      '既有 libraryCatalog/callNumber 只提示冲突，由用户自行决定是否处理',
    ],
    autoDisableOtherPlugins: false,
    writesItemFields: false,
    writesLibraryCatalog: false,
    writesCallNumber: false,
    requiresUserConfirmation: true,
  };
}
