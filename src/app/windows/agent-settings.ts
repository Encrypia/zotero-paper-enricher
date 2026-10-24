import type { UiSettingsSectionContribution } from '../../contracts/agent.js';
import type { DomDocument, DomElement } from '../../ui/dom/dom-types.js';
import { createElement } from '../../ui/dom/shared.js';

export type AgentSettingValue = string | number | boolean | null;

export interface AgentSettingsRenderOptions {
  doc: DomDocument;
  /** 11 的设置窗口容器（`#sections`）。 */
  container: DomElement;
  section: UiSettingsSectionContribution;
  values: Record<string, AgentSettingValue>;
  /** 值变更回调；由窗口脚本写入 prefs（`agent.settings`）。 */
  onChange(key: string, value: AgentSettingValue): void;
}

function createControl(
  doc: DomDocument,
  type: UiSettingsSectionContribution['fields'][number],
  value: AgentSettingValue,
  onChange: (next: AgentSettingValue) => void,
): DomElement {
  if (type.type === 'boolean') {
    const input = createElement(doc, 'input');
    input.setAttribute('type', 'checkbox');
    input.checked = value === true;
    input.addEventListener('change', () => onChange(input.checked));
    return input;
  }
  if (type.type === 'select') {
    const select = doc.createElement('select');
    for (const option of type.options) {
      const element = createElement(doc, 'option', { text: option.label });
      element.setAttribute('value', option.value);
      if (option.value === String(value ?? '')) select.setAttribute('data-selected', option.value);
      select.append(element);
    }
    select.addEventListener('change', () => onChange(select.value));
    return select;
  }
  const input = createElement(doc, 'input');
  input.setAttribute('type', type.type === 'number' ? 'number' : 'text');
  input.value = value === null || value === undefined ? '' : String(value);
  input.addEventListener('change', () => {
    if (type.type === 'number') {
      const parsed = Number(input.value);
      onChange(Number.isFinite(parsed) ? parsed : (type.defaultValue as number));
      return;
    }
    onChange(input.value);
  });
  return input;
}

/**
 * 渲染 13 的 `UiSettingsSectionContribution`。
 *
 * 13 只导出描述符，11 提供 DOM 辅助；本文件只把字段映射成原生控件，
 * 不含开关语义（`enabled` 等含义由 13 定义、由 prefs 持久化）。
 */
export function renderAgentSettingsSection(options: AgentSettingsRenderOptions): DomElement {
  const { doc, section } = options;
  const wrapper = createElement(doc, 'section', { className: 'settings-section' });
  wrapper.setAttribute('id', `agent-section-${section.id}`);
  wrapper.append(createElement(doc, 'h3', { text: section.title }));
  if (section.description) wrapper.append(createElement(doc, 'p', { text: section.description }));

  for (const field of section.fields) {
    const row = createElement(doc, 'div', { className: 'control' });
    const label = createElement(doc, 'label', { text: field.label });
    const key = field.key;
    label.append(
      createControl(doc, field, options.values[key] ?? field.defaultValue, (next) => options.onChange(key, next)),
    );
    row.append(label);
    if (field.help) row.append(createElement(doc, 'small', { text: field.help, className: 'cell-hint' }));
    wrapper.append(row);
  }

  options.container.append(wrapper);
  return wrapper;
}
