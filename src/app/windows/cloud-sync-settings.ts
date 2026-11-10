import type { DomDocument, DomElement } from '../../ui/dom/dom-types.js';
import { createElement } from '../../ui/dom/shared.js';
import type { CloudSync } from '../cloud-sync.js';

/** 笔记同步的可控入口；由 composition 提供，界面只调用不实现。 */
export interface NoteSyncControls {
  enabled(): boolean;
  setEnabled(value: boolean): void;
  /** 记录与设置写进 Zotero 笔记，并把 WebDAV 上的设置数据删掉。 */
  migrate(): Promise<{ note: boolean; pruned: number }>;
  /** 从 Zotero 笔记还原到本机。 */
  pull(): Promise<{ applied: number; conflicts: string[] }>;
  /** 删除本库全部插件笔记。 */
  cleanup(): Promise<number>;
}

export interface CloudSyncSettingsHandle {
  sync: CloudSync;
  describe(): { directory: string; username: string };
  note?: NoteSyncControls;
}

export function mountCloudSyncSettings(doc: DomDocument, container: DomElement, handle: CloudSyncSettingsHandle): () => void {
  const section = createElement(doc, 'section', { className: 'settings-section' });
  section.setAttribute('id', 'pe-cloud-sync');
  const enabled = createElement(doc, 'input'); enabled.setAttribute('type', 'checkbox'); enabled.checked = handle.sync.enabled();
  const label = createElement(doc, 'label'); label.append(enabled, createElement(doc, 'span', { text: '开启云同步' })); section.append(label);
  enabled.addEventListener('change', () => { handle.sync.setEnabled(enabled.checked); if (enabled.checked) void handle.sync.sync(true); });

  const cloudActions = createElement(doc, 'div', { className: 'settings-actions' });
  const prune = createElement(doc, 'button', { text: '清理冲突归档并重写云端快照' });
  prune.setAttribute('type', 'button');
  prune.title = '删除同步冲突时保留的双端旧值，并把云端数据重写成当前内容的一份完整快照；会上传一份完整快照';
  const noteStatus = createElement(doc, 'p', { className: 'muted', text: '云端体积偏大或下载额度紧张时使用；会上传一份完整快照，体积通常明显小于原快照。' });
  prune.addEventListener('click', () => {
    prune.disabled = true;
    void (async () => {
      try {
        const before = await handle.sync.pruneArchives();
        if (!before.removed) { noteStatus.textContent = '没有需要清理的冲突归档。'; return; }
        noteStatus.textContent = `已安排清理 ${before.removed} 条冲突归档（约 ${(before.bytes / 1048576).toFixed(2)} MB），正在重写云端快照…`;
        const status = await handle.sync.sync(false);
        noteStatus.textContent = `${status.message}（清理 ${before.removed} 条冲突归档约 ${(before.bytes / 1048576).toFixed(2)} MB）`;
      } catch (error) {
        noteStatus.textContent = `清理失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        prune.disabled = false;
      }
    })();
  });
  cloudActions.append(prune);
  section.append(cloudActions, noteStatus);

  if (handle.note) section.append(noteSyncBlock(doc, handle.note));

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

/**
 * 笔记同步区块：把插件数据改存 Zotero 笔记，由 Zotero 自己同步，不再占用网盘额度。
 *
 * 放在云同步区块末尾，因为它是云同步的替代路线；勾选后需要重启 Zotero 才生效
 * （启动时才会执行"从笔记还原"），所以文案里写明这一点。
 */
function noteSyncBlock(doc: DomDocument, note: NoteSyncControls): DomElement {
  const block = createElement(doc, 'div', { className: 'settings-subsection' });
  block.setAttribute('id', 'pe-note-sync');

  const toggle = createElement(doc, 'input'); toggle.setAttribute('type', 'checkbox'); toggle.checked = note.enabled();
  const label = createElement(doc, 'label');
  label.append(toggle, createElement(doc, 'span', { text: '用 Zotero 笔记同步插件数据（实验）' }));
  const hint = createElement(doc, 'p', { className: 'muted', text: '记录与设置写进每个条目下的「Paper Enricher 数据」笔记，跟随 Zotero 数据同步；需要重启 Zotero 生效。' });

  const actions = createElement(doc, 'div', { className: 'settings-actions' });
  const migrate = createElement(doc, 'button', { text: '立即迁移到笔记' });
  migrate.setAttribute('type', 'button');
  migrate.title = '把本机记录与设置写进 Zotero 笔记，并删除网盘上的设置数据';
  const pull = createElement(doc, 'button', { text: '从笔记还原' });
  pull.setAttribute('type', 'button');
  const cleanup = createElement(doc, 'button', { text: '清理插件笔记' });
  cleanup.setAttribute('type', 'button');
  cleanup.title = '删除本库所有「Paper Enricher 数据」笔记（不影响本机数据）';
  const status = createElement(doc, 'p', { className: 'muted', text: '' });
  actions.append(migrate, pull, cleanup);

  const run = (button: DomElement, job: () => Promise<string>): void => {
    button.disabled = true;
    status.textContent = '处理中…';
    void job()
      .then(text => { status.textContent = text; })
      .catch((error: unknown) => { status.textContent = `失败：${error instanceof Error ? error.message : String(error)}`; })
      .finally(() => { button.disabled = false; });
  };

  toggle.addEventListener('change', () => {
    note.setEnabled(toggle.checked);
    status.textContent = toggle.checked
      ? '已开启。重启 Zotero 后会自动从笔记还原，并把设置写进库级笔记。'
      : '已关闭。插件不再读写 Zotero 笔记。';
  });
  migrate.addEventListener('click', () => run(migrate, async () => {
    const result = await note.migrate();
    return `已写入笔记${result.note ? '（内容有更新）' : '（内容未变化）'}，并从网盘删除 ${result.pruned} 项设置数据。`;
  }));
  pull.addEventListener('click', () => run(pull, async () => {
    const result = await note.pull();
    return `已从笔记还原 ${result.applied} 条记录${result.conflicts.length ? `，${result.conflicts.length} 项冲突保留本机` : ''}。`;
  }));
  cleanup.addEventListener('click', () => run(cleanup, async () => {
    const removed = await note.cleanup();
    return `已删除 ${removed} 条插件笔记。`;
  }));

  block.append(label, hint, actions, status);
  return block;
}
