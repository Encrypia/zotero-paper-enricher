import type { FieldId } from '../../contracts/settings.js';
import { SETTINGS_SECTIONS } from '../contributions.js';
import { AI_PROVIDER_PRESETS, aiProviderPreset, guessProviderId } from '../ai-providers.js';
import type { SettingsController, SettingsFormModel } from '../settings-state.js';
import type { DomDocument, DomElement } from './dom-types.js';
import { currentDocument, requireElement } from './dom-types.js';
import { createElement, renderMessages, setStatusLine } from './shared.js';

/**
 * 设置窗口 DOM 绑定（人工验收）。
 * 勾选与顺序调整立即写回 settings 服务；顶部固定显示当前配置状态行与“恢复默认”。
 */
export interface AiModelList {
  ok: boolean;
  models: string[];
  note: string | null;
}

export interface AiCredentialSaveResult {
  ok: boolean;
  credentialRef: string | null;
  note: string | null;
}

export interface SettingsWindowOptions {
  controller: SettingsController;
  doc?: DomDocument | null;
  /** 拉取服务商可用模型；缺省时只能用「自定义」手填。 */
  listModels?: (baseUrl: string, credentialRef: string | null) => Promise<AiModelList>;
  /** 把密钥本体存进系统凭据库，返回可写入 prefs 的引用。 */
  saveCredential?: (providerId: string, secret: string) => Promise<AiCredentialSaveResult>;
  /** 清除该服务商已保存的密钥。 */
  clearCredential?: (providerId: string) => Promise<void>;
  /** 该服务商是否已有密钥；有则返回引用，否则 null。 */
  checkCredential?: (providerId: string) => Promise<string | null>;
  /** AI 配置落库后调用，让运行中的 AI 服务立刻生效。 */
  applyAiConfig?: () => void;
}

function sectionDescription(moduleId: string): string {
  return SETTINGS_SECTIONS.find((section) => section.moduleId === moduleId)?.description ?? '';
}

interface RowOptions {
  /** 行首标签；省略时只渲染控件。 */
  label?: string;
  /** 控件（input/textarea/select）。 */
  control?: DomElement;
  /** 复选框控件：与 `label` 内联成一行。 */
  toggle?: DomElement;
  hint?: string;
  /** 额外说明节点（可动态更新文本）。 */
  hints?: DomElement[];
  /** 行右侧的按钮，同一行右对齐。 */
  actions?: DomElement[];
  /** 控件多行（textarea）时顶部对齐。 */
  tall?: boolean;
}

/** 一行一个设置项：标签在左，控件占中间，按钮靠右。 */
function row(doc: DomDocument, options: RowOptions): DomElement {
  const element = createElement(doc, 'div', { className: options.tall ? 'row row-tall' : 'row' });

  const body = createElement(doc, 'div', { className: 'row-body' });
  if (options.toggle) {
    const label = createElement(doc, 'label', { text: options.label ?? '' });
    label.append(options.toggle);
    body.append(label);
  } else if (options.label) {
    body.append(createElement(doc, 'label', { text: options.label, className: 'row-label' }));
  }
  if (options.control) body.append(options.control);
  if (options.hint) body.append(createElement(doc, 'small', { text: options.hint, className: 'cell-hint' }));
  if (options.hints) body.append(...options.hints);
  element.append(body);

  if (options.actions?.length) {
    const actions = createElement(doc, 'div', { className: 'row-actions' });
    actions.append(...options.actions);
    element.append(actions);
  }
  return element;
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

/** 排序用的紧凑箭头按钮：只显示符号，说明放在 aria-label / title 里。 */
function iconButton(doc: DomDocument, symbol: string, label: string, onClick: () => void): DomElement {
  const element = createElement(doc, 'button', { text: symbol, className: 'icon-button' });
  element.setAttribute('type', 'button');
  element.setAttribute('aria-label', label);
  element.title = label;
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
      const section = createElement(doc, 'section', { className: 'section' });
      section.append(createElement(doc, 'h2', { text: module.title }));
      section.append(createElement(doc, 'p', { text: sectionDescription(module.moduleId), className: 'muted' }));
      for (const field of module.fields) {
        const fieldBox = createElement(doc, 'div', { className: 'field' });
        fieldBox.append(
          row(doc, {
            label: field.label,
            toggle: checkbox(doc, '', field.enabled, (next) => {
              void controller.setFieldEnabled(module.moduleId, field.field as FieldId, next);
            }),
            hint: field.hint,
          }),
        );

        const list = createElement(doc, 'ol', { className: 'provider-list' });
        field.providers.forEach((provider, index) => {
          const item = createElement(doc, 'li', { className: 'provider-chip' });
          item.append(
            checkbox(doc, '', provider.enabled, (next) => {
              void controller.setProviderEnabled(module.moduleId, field.field as FieldId, provider.id, next);
            }),
          );
          item.append(createElement(doc, 'span', { text: String(index + 1), className: 'provider-index' }));
          item.append(createElement(doc, 'span', { text: provider.label, className: 'provider-label' }));
          if (provider.credentialLabel) {
            item.append(createElement(doc, 'small', { text: provider.credentialLabel, className: 'cell-hint' }));
          }
          const actions = createElement(doc, 'span', { className: 'row-actions' });
          if (index > 0) {
            actions.append(
              iconButton(doc, '↑', `上移 ${provider.label}`, () => {
                void controller.moveProvider(module.moduleId, field.field as FieldId, provider.id, -1);
              }),
            );
          }
          if (index < field.providers.length - 1) {
            actions.append(
              iconButton(doc, '↓', `下移 ${provider.label}`, () => {
                void controller.moveProvider(module.moduleId, field.field as FieldId, provider.id, 1);
              }),
            );
          }
          item.append(actions);
          list.append(item);
        });
        fieldBox.append(list);

        if (field.template !== null) {
          const templateInput = input(doc, field.template, 'text');
          templateInput.setAttribute('aria-label', `${field.label}模板`);
          fieldBox.append(
            row(doc, {
              label: '分区模板',
              control: templateInput,
              hint: field.hint,
              actions: [
                button(doc, '保存模板', () => {
                  void controller.setTemplate(module.moduleId, field.field as FieldId, templateInput.value);
                }),
              ],
            }),
          );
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

    const preferences = createElement(doc, 'section', { className: 'section' });
    preferences.append(createElement(doc, 'h2', { text: '推荐、容器与 AI' }));

    const batch = input(doc, String(model.preferences.batchSize), 'number');
    preferences.append(
      row(doc, {
        label: '每批推荐数量',
        control: batch,
        hint: '“开始推荐”一次显示的条数。',
        actions: [
          button(doc, '保存批次', () => {
            void controller.updatePreferences({ batchSize: Number.parseInt(batch.value, 10) });
          }),
        ],
      }),
    );

    const capacity = input(doc, String(model.preferences.newTermCapacity), 'number');
    preferences.append(
      row(doc, {
        label: '新词容器容量',
        control: capacity,
        hint: '达到容量即暂停 AI 批次。',
        actions: [
          button(doc, '保存容量', () => {
            void controller.updatePreferences({ newTermCapacity: Number.parseInt(capacity.value, 10) });
          }),
        ],
      }),
    );

    const usage = input(doc, model.preferences.usageLimitCharacters === null ? '' : String(model.preferences.usageLimitCharacters), 'number');
    preferences.append(
      row(doc, {
        label: '单批材料字符上限',
        control: usage,
        hint: '留空表示不限制。',
        actions: [
          button(doc, '保存上限', () => {
            const raw = usage.value.trim();
            void controller.updatePreferences({ usageLimitCharacters: raw === '' ? null : Number.parseInt(raw, 10) });
          }),
        ],
      }),
    );

    preferences.append(
      row(doc, {
        label: '写入 Zotero 标签（pe/ 命名空间）',
        toggle: checkbox(doc, '', model.preferences.writeZoteroTags, (next) => {
          void controller.updatePreferences({ writeZoteroTags: next });
        }),
      }),
    );

    const topList = textarea(doc, model.preferences.topJournalList.join('\n'), 4);
    preferences.append(
      row(doc, {
        label: 'Top 期刊名单（每行一条）',
        control: topList,
        tall: true,
        actions: [
          button(doc, '保存 Top 名单', () => {
            void controller.updatePreferences({
              topJournalList: topList.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
            });
          }),
        ],
      }),
    );

    const aliases = textarea(
      doc,
      model.preferences.journalAliases.map((alias) => `${alias.from} => ${alias.to}`).join('\n'),
      4,
    );
    preferences.append(
      row(doc, {
        label: '期刊别名表（每行“别名 => 规范名”）',
        control: aliases,
        tall: true,
        actions: [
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
        ],
      }),
    );

    const ai = model.preferences.ai;
    const aiSection = createElement(doc, 'section', { className: 'section' });
    aiSection.append(createElement(doc, 'h2', { text: 'AI 供应商（AI总结 与 关键词标签共用）' }));
    aiSection.append(
      createElement(doc, 'p', {
        text:
          '插件自己调用模型时使用这里的配置。按顺序：选服务商 → 填接口地址 → 粘贴 API Key 并保存 → 获取模型列表 → 保存 AI 配置。' +
          '密钥存进 Zotero 的系统凭据库，配置里只保留引用，界面与日志都不会出现密钥本体。',
        className: 'muted',
      }),
    );

    const baseUrl = input(doc, ai.baseUrl);
    baseUrl.setAttribute('placeholder', 'https://api.openai.com/v1');
    const timeout = input(doc, String(ai.timeoutMs), 'number');

    // —— 密钥：先填 Key 并存进系统凭据库，才有资格查模型列表 ——
    // 引用只从凭据库按服务商查，不进视图模型（避免原始引用出现在界面数据里）。
    let credentialRef: string | null = null;
    const apiKey = input(doc, '', 'password');
    apiKey.setAttribute('placeholder', '粘贴 API Key（保存后只留引用）');
    apiKey.setAttribute('aria-label', 'API Key');
    const keyHint = createElement(doc, 'small', {
      text: ai.credentialLabel === '未配置' ? '还没有保存密钥；填好后点「保存密钥」。' : `已保存：${ai.credentialLabel}`,
      className: 'cell-hint',
    });
    const saveKey = button(doc, '保存密钥', () => {
      void (async () => {
        const secret = apiKey.value.trim();
        if (!secret) {
          keyHint.textContent = '请先粘贴 API Key。';
          return;
        }
        if (!options.saveCredential) {
          keyHint.textContent = '当前环境不支持保存密钥。';
          return;
        }
        keyHint.textContent = '正在保存…';
        try {
          const saved = await options.saveCredential(providerSelect.value, secret);
          if (!saved.ok || !saved.credentialRef) {
            keyHint.textContent = saved.note ?? '保存密钥失败。';
            return;
          }
          credentialRef = saved.credentialRef;
          apiKey.value = '';
          keyHint.textContent = '已保存到系统凭据库。';
          await controller.setAiConfig({ credentialRef: saved.credentialRef, providerId: providerSelect.value });
          options.applyAiConfig?.();
          void fetchModels();
        } catch (error) {
          keyHint.textContent = `保存密钥失败：${error instanceof Error ? error.message : String(error)}`;
        }
      })();
    });
    const clearKey = button(doc, '清除密钥', () => {
      void (async () => {
        if (!options.clearCredential) return;
        await options.clearCredential(providerSelect.value).catch(() => undefined);
        credentialRef = null;
        await controller.setAiConfig({ credentialRef: null, providerId: providerSelect.value }).catch(() => undefined);
        options.applyAiConfig?.();
        keyHint.textContent = '密钥已清除；获取模型列表前需要重新填写。';
      })();
    });
    const keyRow = row(doc, {
      label: 'API Key',
      control: apiKey,
      hints: [keyHint],
      actions: [saveKey, clearKey],
    });

    // 模型：必须已有密钥，才允许查列表；仍可「自定义…」手填。
    const CUSTOM_MODEL = '__custom__';
    const modelSelect = createElement(doc, 'select', { className: 'model-select' });
    const modelInput = input(doc, ai.model);
    modelInput.setAttribute('placeholder', '模型名，例如 gpt-4o-mini');
    modelInput.hidden = true;
    const modelHint = createElement(doc, 'small', {
      text: '保存 API Key 后才能获取模型列表。',
      className: 'cell-hint',
    });
    const rebuildModelOptions = (models: readonly string[], selected: string): void => {
      modelSelect.replaceChildren();
      const list = [...models];
      if (selected && !list.includes(selected)) list.unshift(selected);
      for (const id of list) {
        const option = createElement(doc, 'option', { text: id });
        option.setAttribute('value', id);
        modelSelect.append(option);
      }
      const custom = createElement(doc, 'option', { text: '自定义…' });
      custom.setAttribute('value', CUSTOM_MODEL);
      modelSelect.append(custom);
      const target = selected && list.includes(selected) ? selected : (list[0] ?? CUSTOM_MODEL);
      modelSelect.value = target;
      modelInput.hidden = target !== CUSTOM_MODEL;
      if (target === CUSTOM_MODEL && !modelInput.value) modelInput.value = selected;
    };
    rebuildModelOptions([], ai.model);
    modelSelect.addEventListener('change', () => {
      modelInput.hidden = modelSelect.value !== CUSTOM_MODEL;
      if (modelSelect.value !== CUSTOM_MODEL) modelInput.value = modelSelect.value;
      else modelInput.focus();
    });
    const currentModel = (): string =>
      modelSelect.value === CUSTOM_MODEL ? modelInput.value.trim() : modelSelect.value;

    const fetchModels = async (): Promise<void> => {
      if (!options.listModels) {
        modelHint.textContent = '当前环境不支持自动获取模型，请用「自定义…」手填。';
        return;
      }
      const url = baseUrl.value.trim();
      if (!url) {
        modelHint.textContent = '先填写接口地址。';
        return;
      }
      if (!credentialRef) {
        modelHint.textContent = '先保存 API Key，才能获取模型列表。';
        return;
      }
      modelHint.textContent = '正在获取模型列表…';
      try {
        const result = await options.listModels(url, credentialRef);
        if (!result.ok) {
          modelHint.textContent = result.note ?? '没有取到模型列表，可改用「自定义…」手填。';
          return;
        }
        rebuildModelOptions(result.models, currentModel());
        modelHint.textContent = `已获取 ${result.models.length} 个模型。`;
      } catch (error) {
        modelHint.textContent = `获取模型列表失败：${error instanceof Error ? error.message : String(error)}`;
      }
    };

    const providerSelect = createElement(doc, 'select', { className: 'provider-select' });
    const currentProviderId = ai.providerId || guessProviderId(ai.baseUrl);
    for (const preset of AI_PROVIDER_PRESETS) {
      const option = createElement(doc, 'option', { text: preset.label });
      option.setAttribute('value', preset.id);
      providerSelect.append(option);
    }
    providerSelect.value = currentProviderId;
    const providerRow = row(doc, {
      label: '服务商',
      control: providerSelect,
      hint: aiProviderPreset(currentProviderId)?.note ?? undefined,
    });

    /** 某项服务商是否已存密钥；有就记下引用（不显示原文本）。 */
    const syncCredentialState = async (providerId: string): Promise<string | null> => {
      const found = options.checkCredential
        ? await options.checkCredential(providerId).catch(() => null)
        : null;
      credentialRef = found;
      keyHint.textContent = found ? '该服务商已保存密钥。' : '该服务商还没有保存密钥；填好后点「保存密钥」。';
      modelHint.textContent = found ? '点「获取模型列表」按账号拉取可用模型。' : '保存 API Key 后才能获取模型列表。';
      return found;
    };
    // 首次进入：按当前服务商查一次已保存的密钥。
    void syncCredentialState(currentProviderId).then((found) => {
      if (found) void fetchModels();
    });
    providerSelect.addEventListener('change', () => {
      const preset = aiProviderPreset(providerSelect.value);
      if (!preset) return;
      // 只填输入框，点「保存 AI 配置」才写库；自定义项保留用户已填内容。
      if (preset.baseUrl) baseUrl.value = preset.baseUrl;
      const hint = providerRow.querySelector('.cell-hint');
      if (hint) hint.textContent = preset.note ?? '';
      // 每个服务商一个凭据槽：切过去时看它自己有没有保存过密钥。
      void syncCredentialState(providerSelect.value).then((found) => {
        if (found) void fetchModels();
      });
    });

    aiSection.append(
      providerRow,
      row(doc, { label: '接口地址', control: baseUrl, hint: '仅 https，以 /v1 结尾。' }),
      keyRow,
      row(doc, {
        label: '模型',
        control: (() => {
          const wrap = createElement(doc, 'div', { className: 'model-controls' });
          wrap.append(modelSelect, modelInput, modelHint);
          return wrap;
        })(),
        actions: [
          button(doc, '获取模型列表', () => {
            void fetchModels();
          }),
        ],
      }),
      row(doc, { label: '超时（毫秒）', control: timeout, hint: '默认 60000。' }),
    );

    aiSection.append(
      row(doc, {
        actions: [
          button(doc, '保存 AI 配置', () => {
            void (async () => {
              await controller.setAiConfig({
                providerId: providerSelect.value,
                baseUrl: baseUrl.value.trim(),
                model: currentModel(),
                timeoutMs: Number.parseInt(timeout.value, 10),
                credentialRef: credentialRef ?? undefined,
              });
              options.applyAiConfig?.();
            })();
          }),
          button(doc, '测试连接', () => {
            void controller.testConnection();
          }),
        ],
      }),
    );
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
