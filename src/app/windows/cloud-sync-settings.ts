import type { DomDocument, DomElement } from '../../ui/dom/dom-types.js';
import { createElement } from '../../ui/dom/shared.js';

/** 笔记同步的控制入口；界面只调用，逻辑在 composition / note-sync。 */
export interface NoteSyncControls {
  enabled(): boolean;
  /** 勾选即开启：写入开关 → 迁移到笔记 → 停用 WebDAV；取消则只关饳。 */
  setEnabled(value: boolean): Promise<{ migrated: boolean; pruned: number }>;
}

export interface CloudSyncSettingsHandle { note?: NoteSyncControls }

/**
 * 设置顶部的「开启插件信息云同步」复选框：
 *
 * 只保留一个选项，不再露出 WebDAV 的清理/重写按钮——那些动作已并入"迁移到笔记"。
 * 勾选/取消都不需要额外点击：写开关、当场迁移，下次启动自动还原。
 */
export function mountCloudSyncSettings(doc: DomDocument, container: DomElement, handle: CloudSyncSettingsHandle): () => void {
  const note = handle.note;
  const checkbox = doc.getElementById('chk-note-sync') as DomElement | null;
  if (!note || !checkbox) return () => undefined;

  const input = checkbox as unknown as { checked: boolean; disabled: boolean; addEventListener(type: string, listener: () => void): void; removeEventListener?(type: string, listener: () => void): void };
  input.checked = note.enabled();
  const status = doc.getElementById('config-status') as DomElement | null;

  const onChange = (): void => {
    const wanted = input.checked;
    input.disabled = true;
    void note.setEnabled(wanted)
      .then(result => {
        if (status) {
          status.textContent = wanted
            ? `已开启：记录与设置已写入 Zotero 笔记${result.pruned ? `，并从网盘清除 ${result.pruned} 项旧数据` : ''}。下次同步下来的笔记会自动解码。`
            : '已关闭插件信息云同步。';
        }
      })
      .catch((error: unknown) => {
        input.checked = !wanted;
        if (status) status.textContent = `切换失败：${error instanceof Error ? error.message : String(error)}`;
      })
      .finally(() => { input.disabled = false; });
  };
  input.addEventListener('change', onChange);

  // 其余位置仍需一个可见说明：链接到模板里已有的状态行。
  if (!status) container.append(createElement(doc, 'p', { className: 'muted', text: '开启后插件信息由 Zotero 笔记同步；同步下来的笔记会自动解码。' }));
  return () => { input.removeEventListener?.('change', onChange); };
}
