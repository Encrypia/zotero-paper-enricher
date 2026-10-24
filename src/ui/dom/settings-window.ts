import type { FieldId } from '../../contracts/settings.js';
import { SETTINGS_SECTIONS } from '../contributions.js';
import type { SettingsController, SettingsFormModel } from '../settings-state.js';
import type { DomDocument, DomElement } from './dom-types.js';
import { currentDocument, requireElement } from './dom-types.js';
import { createElement, renderMessages, setStatusLine } from './shared.js';

/**
 * 设置窗口 DOM 绑定（人工验收）。
 * 勾选与顺序调整立即写回 settings 服务；顶部固定显示当前配置状态行与“恢复默认”。
 */
export interface SettingsWindowOptions {
  controller: SettingsController;
  doc?: DomDocument | null;
}

function sectionDescription(moduleId: string): string {
  return SETTINGS_SECTIONS.find((section) => section.moduleId === moduleId)?.description ?? '';
}

function labelled(doc: DomDocument, text: string, control: DomElement, hint?: string): DomElement {
  const wrapper = doc.createElement('div');
  wrapper.className = 'control';
  const label = createElement(doc, 'label', { text });
  label.append(control);
  wrapper.append(label);
  if (hint) wrapper.append(createElement(doc, 'small', { text: hint, className: 'cell-hint' }));
  return wrapper;
}

function checkbox(
  doc: DomDocument,
  label: string,
  checked: boolean,
  onChange: (next: boolean) => void,
): DomElement {
  const input = createElement(doc, 'input');
  input.setAttribute('type', 'checkbox');
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const wrapper = createElement(doc, 'label', { text: label });
  wrapper.append(input);
  return wrapper;
}

function textarea(doc: DomDocument, value: string, rows: number): DomElement {
  const element = createElement(doc, 'textarea');
  element.value = value;
  element.setAttribute('rows', String(rows));
  return element;
}

function input(doc: DomDocument, value: string, type = 'text'): DomElement {
  const element = createElement(doc, 'input');
  element.setAttribute('type', type);
  element.value = value;
  return element;
}

function button(doc: DomDocument, text: string, onClick: () => void): DomElement {
  const element = createElement(doc, 'button', { text });
  element.setAttribute('type', 'button');
  element.addEventListener('click', () => onClick());
  return element;
}

export function mountSettingsWindow(options: SettingsWindowOptions): () => void {
  const doc = options.doc ?? currentDocument();
  if (!doc) return () => undefined;
  const controller = options.controller;
  const status = requireElement(doc, 'config-status');
  const root = requireElement(doc, 'sections');
  const messages = requireElement(doc, 'messages');
  const resetButton = requireElement(doc, 'btn-reset');

  const render = (model: SettingsFormModel): void => {
    setStatusLine(status, `${model.statusLine}${model.isDefault ? ' · 全部为默认配置' : ''}`);
    renderMessages(doc, messages, model.messages);
    root.replaceChildren();

    for (const module of model.modules) {
      const section = doc.createElement('section');
      section.className = 'section';
      section.append(createElement(doc, 'h2', { text: module.title }));
      section.append(createElement(doc, 'p', { text: sectionDescription(module.moduleId), className: 'muted' }));
      for (const field of module.fields) {
        const fieldBox = doc.createElement('div');
        fieldBox.className = 'field';
        fieldBox.append(
          checkbox(doc, field.label, field.enabled, (next) => {
            void controller.setFieldEnabled(module.moduleId, field.field as FieldId, next);
          }),
        );
        fieldBox.append(createElement(doc, 'small', { text: field.hint, className: 'cell-hint' }));

        const list = doc.createElement('ol');
        list.className = 'provider-list';
        for (const provider of field.providers) {
          const item = doc.createElement('li');
          item.append(
            checkbox(doc, provider.label, provider.enabled, (next) => {
              void controller.setProviderEnabled(module.moduleId, field.field as FieldId, provider.id, next);
            }),
          );
          if (provider.credentialLabel) {
            item.append(createElement(doc, 'small', { text: provider.credentialLabel, className: 'cell-hint' }));
          }
          const up = button(doc, '上移', () => {
            void controller.moveProvider(module.moduleId, field.field as FieldId, provider.id, -1);
          });
          up.setAttribute('aria-label', `上移 ${provider.label}`);
          const down = button(doc, '下移', () => {
            void controller.moveProvider(module.moduleId, field.field as FieldId, provider.id, 1);
          });
          down.setAttribute('aria-label', `下移 ${provider.label}`);
          item.append(up, down);
          list.append(item);
        }
        fieldBox.append(list);

        if (field.template !== null) {
          const templateInput = input(doc, field.template, 'text');
          templateInput.setAttribute('aria-label', `${field.label}模板`);
          const save = button(doc, '保存模板', () => {
            void controller.setTemplate(module.moduleId, field.field as FieldId, templateInput.value);
          });
          fieldBox.append(labelled(doc, '分区模板', templateInput, field.hint));
          fieldBox.append(save);
          if (field.templateIssues.length) {
            fieldBox.append(
              createElement(doc, 'p', { text: `模板问题：${field.templateIssues.join('；')}`, className: 'message message-error' }),
            );
          } else if (field.templateSample) {
            fieldBox.append(createElement(doc, 'p', { text: `样例：${field.templateSample}`, className: 'muted' }));
          }
        }
        section.append(fieldBox);
      }
      root.append(section);
    }

    const preferences = doc.createElement('section');
    preferences.className = 'section';
    preferences.append(createElement(doc, 'h2', { text: '推荐、容器与 AI' }));

    const batch = input(doc, String(model.preferences.batchSize), 'number');
    preferences.append(
      labelled(doc, '每批推荐数量', batch, '“开始推荐”一次显示的条数。'),
      button(doc, '保存批次', () => {
        void controller.updatePreferences({ batchSize: Number.parseInt(batch.value, 10) });
      }),
    );

    const capacity = input(doc, String(model.preferences.newTermCapacity), 'number');
    preferences.append(
      labelled(doc, '新词容器容量', capacity, '达到容量即暂停 AI 批次。'),
      button(doc, '保存容量', () => {
        void controller.updatePreferences({ newTermCapacity: Number.parseInt(capacity.value, 10) });
      }),
    );

    const usage = input(doc, model.preferences.usageLimitCharacters === null ? '' : String(model.preferences.usageLimitCharacters), 'number');
    preferences.append(
      labelled(doc, '单批材料字符上限', usage, '留空表示不限制。'),
      button(doc, '保存上限', () => {
        const raw = usage.value.trim();
        void controller.updatePreferences({ usageLimitCharacters: raw === '' ? null : Number.parseInt(raw, 10) });
      }),
    );

    preferences.append(
      checkbox(doc, '写入 Zotero 标签（pe/ 命名空间）', model.preferences.writeZoteroTags, (next) => {
        void controller.updatePreferences({ writeZoteroTags: next });
      }),
    );

    const topList = textarea(doc, model.preferences.topJournalList.join('\n'), 4);
    preferences.append(
      labelled(doc, 'Top 期刊名单（每行一条）', topList),
      button(doc, '保存 Top 名单', () => {
        void controller.updatePreferences({
          topJournalList: topList.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
        });
      }),
    );

    const aliases = textarea(
      doc,
      model.preferences.journalAliases.map((alias) => `${alias.from} => ${alias.to}`).join('\n'),
      4,
    );
    preferences.append(
      labelled(doc, '期刊别名表（每行“别名 => 规范名”）', aliases),
      button(doc, '保存别名表', () => {
        const journalAliases = aliases.value
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const [from = '', to = ''] = line.split('=>').map((part) => part.trim());
            return { from, to };
          });
        void controller.updatePreferences({ journalAliases });
      }),
    );

    const ai = model.preferences.ai;
    const aiSection = doc.createElement('section');
    aiSection.className = 'section';
    aiSection.append(createElement(doc, 'h2', { text: 'AI 供应商（AI总结 与 关键词标签共用）' }));
    aiSection.append(
      createElement(doc, 'p', {
        text:
          '插件自己调用模型时使用这里的配置。OpenAI 兼容接口填到以 /v1 结尾的地址即可；' +
          '密钥只以「凭据引用」保存，界面不显示密钥本体。未配置时 AI总结 与关键词标签不可用。',
        className: 'muted',
      }),
    );

    const baseUrl = input(doc, ai.baseUrl);
    baseUrl.setAttribute('placeholder', 'https://api.openai.com/v1');
    const modelInput = input(doc, ai.model);
    modelInput.setAttribute('placeholder', 'gpt-4o-mini');
    const credential = input(doc, '', 'password');
    credential.setAttribute('placeholder', '凭据引用（不要粘贴密钥本体）');
    const timeout = input(doc, String(ai.timeoutMs), 'number');

    aiSection.append(
      labelled(doc, '接口地址', baseUrl, '仅 https。'),
      labelled(doc, '模型', modelInput, '填该服务支持的具体模型名。'),
      labelled(doc, '凭据引用', credential, `当前：${ai.credentialLabel}；密钥本体不会写入配置。`),
      labelled(doc, '超时（毫秒）', timeout, '默认 60000。'),
    );

    const aiActions = doc.createElement('div');
    aiActions.append(
      button(doc, '保存 AI 配置', () => {
        void controller.setAiConfig({
          baseUrl: baseUrl.value.trim(),
          model: modelInput.value.trim(),
          timeoutMs: Number.parseInt(timeout.value, 10),
          credentialRef: credential.value.trim()
            ? credential.value.trim()
            : ai.credentialLabel === '未配置'
              ? null
              : undefined,
        });
      }),
      button(doc, '测试连接', () => {
        void controller.testConnection();
      }),
    );
    aiSection.append(aiActions);
    root.append(aiSection);

    root.append(preferences);
  };

  resetButton.addEventListener('click', () => {
    void controller.resetAll();
  });

  const unsubscribe = controller.subscribe((model) => render(model));
  void controller.load();
  render(controller.model);
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
