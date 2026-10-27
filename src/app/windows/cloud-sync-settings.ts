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
