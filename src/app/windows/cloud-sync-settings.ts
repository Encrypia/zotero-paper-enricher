import type { DomDocument, DomElement } from '../../ui/dom/dom-types.js';
import { createElement } from '../../ui/dom/shared.js';
import type { CloudSync } from '../cloud-sync.js';

export interface CloudSyncSettingsHandle { sync: CloudSync; describe(): { directory: string; username: string } }
export function mountCloudSyncSettings(doc: DomDocument, container: DomElement, handle: CloudSyncSettingsHandle): () => void {
  const section = createElement(doc, 'section', { className: 'settings-section' });
  section.setAttribute('id', 'pe-cloud-sync');
  const enabled = createElement(doc, 'input'); enabled.setAttribute('type', 'checkbox'); enabled.checked = handle.sync.enabled();
  const label = createElement(doc, 'label'); label.append(enabled, createElement(doc, 'span', { text: '开启云同步' })); section.append(label);
  enabled.addEventListener('change', () => { handle.sync.setEnabled(enabled.checked); if (enabled.checked) void handle.sync.sync(true); });

  const actions = createElement(doc, 'div', { className: 'settings-actions' });
  const prune = createElement(doc, 'button', { text: '清理冲突归档并重写云端快照' });
  prune.setAttribute('type', 'button');
  prune.title = '删除同步冲突时保留的双端旧值，并把云端数据重写成当前内容的一份完整快照';
  const note = createElement(doc, 'p', { className: 'muted', text: '云端体积偏大或下载额度紧张时使用；会上传一份完整快照，体积通常明显小于原快照。' });
  prune.addEventListener('click', () => {
    prune.disabled = true;
    void (async () => {
      try {
        const before = await handle.sync.pruneArchives();
        if (!before.removed) { note.textContent = '没有需要清理的冲突归档。'; return; }
        note.textContent = `已安排清理 ${before.removed} 条冲突归档（约 ${(before.bytes / 1048576).toFixed(2)} MB），正在重写云端快照…`;
        const status = await handle.sync.sync(false);
        note.textContent = `${status.message}（清理 ${before.removed} 条冲突归档约 ${(before.bytes / 1048576).toFixed(2)} MB）`;
      } catch (error) {
        note.textContent = `清理失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        prune.disabled = false;
      }
    })();
  });
  actions.append(prune);
  section.append(actions, note);
  container.append(section);
  let revision = handle.sync.status().revision;
  return handle.sync.subscribe(value => {
    if (value.revision === revision) return;
    revision = value.revision;
    // Prevent an open stale form from publishing its old values after background restore.
    const own = new Set(section.querySelectorAll('input,button,select,textarea,menulist'));
    for (const control of container.querySelectorAll('input,button,select,textarea,menulist')) if (!own.has(control)) control.disabled = true;
    const reset = doc.getElementById('btn-reset'); if (reset) reset.disabled = true;
  });
}
