import type { DomDocument, DomElement } from '../../ui/dom/dom-types.js';
import { createElement } from '../../ui/dom/shared.js';

/** 笔记同步的控制入口；界面只调用，逻辑在 composition / note-sync。 */
export interface NoteSyncControls {
  enabled(): boolean;
  /** 勾选即开启：写入开关 → 迁移到笔记 → 停用 WebDAV；取消则只关饳。 */
  setEnabled(value: boolean): Promise<{ migrated: boolean; pruned: number }>;
  /**
   * 完整推送：忽略增量脏集合，把所有记录与设置重写一遍。
   * 平时只会推送变化的那几条笔记，这里用于兜底修复（笔记被误删、旧版本残留等）。
   */
  pushAll?(): Promise<{ notes: number; written: number; skipped: number; orphans: number; skippedOrphans: number } | null>;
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

  // 「完整推送」：与开关同一行，兜底把所有记录与设置重写一遍。
  const pushButton = doc.getElementById('btn-push-notes') as DomElement | null;
  const onPush = (): void => {
    if (!note.pushAll) return;
    const button = pushButton as unknown as { disabled: boolean } | null;
    if (button) button.disabled = true;
    if (status) status.textContent = '正在完整推送…';
    void note.pushAll()
      .then(result => {
        if (!status) return;
        status.textContent = result
          ? `完整推送完成：写入 ${result.written} 条，跳过 ${result.skipped} 条（内容未变化），无归属记录 ${result.skippedOrphans} 条。`
          : '完整推送未执行：请先开启插件信息云同步。';
      })
      .catch((error: unknown) => {
        if (status) status.textContent = `完整推送失败：${error instanceof Error ? error.message : String(error)}`;
      })
      .finally(() => { if (button) button.disabled = false; });
  };
  pushButton?.addEventListener('click', onPush);

  // 其余位置仍需一个可见说明：链接到模板里已有的状态行。
  if (!status) container.append(createElement(doc, 'p', { className: 'muted', text: '开启后插件信息由 Zotero 笔记同步；同步下来的笔记会自动解码。' }));
  return () => {
    input.removeEventListener?.('change', onChange);
    (pushButton as unknown as { removeEventListener?(type: string, listener: () => void): void } | null)?.removeEventListener?.('click', onPush);
  };
}
