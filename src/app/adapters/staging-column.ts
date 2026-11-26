/** 待合并 PDF 的条目行标记：自定义列显示图标，等价“重复插件那种特殊样式”。 */

export const STAGING_TAG = 'pe/待合并PDF';
export const STAGING_COLUMN_PLUGIN_ID = 'paper-enricher@local.research';

interface TagLike {
  tag?: string;
}

/** 条目是否带“待合并”标记（导出给测试与列渲染共用）。 */
export function isStagingItem(item: unknown): boolean {
  try {
    const candidate = item as { getTags?(): TagLike[]; tags?: TagLike[] };
    const tags = candidate?.getTags?.() ?? candidate?.tags ?? [];
    return tags.some((tag) => String(tag?.tag ?? '').trim() === STAGING_TAG);
  } catch {
    return false;
  }
}

/**
 * 注册「待合并」列：带 `pe/待合并PDF` 标签的条目显示一个图标，
 * 其它条目不显示内容。返回注销函数；Zotero 不支持该 API 时为空操作。
 */
export function registerStagingColumn(zotero: unknown): () => void {
  const api = zotero as {
    ItemTreeManager?: {
      registerColumns?(options: Record<string, unknown>): unknown;
      unregisterColumns?(pluginID: string): void;
    };
  };
  const manager = api.ItemTreeManager;
  if (typeof manager?.registerColumns !== 'function') return () => {};
  try {
    manager.registerColumns({
      dataKey: 'peStaging',
      label: '',
      pluginID: STAGING_COLUMN_PLUGIN_ID,
      width: 22,
      renderCell: (_index: unknown, data: unknown, _column: unknown, _isFirstColumn: unknown, doc: { createElement(tag: string): { textContent: string; title: string; setAttribute(n: string, v: string): void } }) => {
        const span = doc.createElement('span');
        if (!isStagingItem(data)) return span;
        span.textContent = '⇩';
        span.title = '下载的 PDF 尚未合并到原文献';
        span.setAttribute('aria-label', '待合并 PDF');
        span.setAttribute('style', 'color:#cf222e;font-weight:600');
        return span;
      },
    });
  } catch {
    return () => {};
  }
  return () => {
    try {
      manager.unregisterColumns?.(STAGING_COLUMN_PLUGIN_ID);
    } catch {
      // 注销失败不影响运行。
    }
  };
}
