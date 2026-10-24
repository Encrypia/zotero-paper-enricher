import type { FieldId } from '../../contracts/settings.js';
import { SETTINGS_SECTIONS } from '../contributions.js';
import { AI_PROVIDER_PRESETS, aiProviderPreset, guessProviderId } from '../ai-providers.js';
import type { SettingsController, SettingsFormModel } from '../settings-state.js';
import type { DomDocument, DomElement } from './dom-types.js';
import { currentDocument, requireElement } from './dom-types.js';
import type { MessageScope, UiMessage } from '../messages.js';
import { createElement, renderMessages, setStatusLine } from './shared.js';

/**
 * 设置窗口 DOM 绑定（人工验收）。
 *
 * 两条渲染路径：
 * - 模块区块（字段开关、来源顺序、分区模板）每次重画，值全部来自模型，重建安全；
 * - 「推荐、容器与 AI」区块只建一次并复用同一批 DOM 节点——否则每次写库都会重画，
 *   用户正在输入的接口地址 / API Key / 模型名会被旧值覆盖成空。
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
  /** 拉取服务商可用模型。 */
  listModels?: (baseUrl: string, credentialRef: string | null) => Promise<AiModelList>;
  /** 把密钥本体存进系统凭据库，返回可写入 prefs 的引用。 */
  saveCredential?: (providerId: string, secret: string) => Promise<AiCredentialSaveResult>;
  /** 清除该服务商已保存的密钥。 */
  clearCredential?: (providerId: string) => Promise<void>;
  /** 该服务商是否已有密钥；有则返回引用，否则 null。 */
  checkCredential?: (providerId: string) => Promise<string | null>;
  /** 已保存密钥的遮蔽显示（例如 `sk-…a1b2`），用于回填输入框。 */
  maskCredential?: (providerId: string) => Promise<string | null>;
  /** AI 配置落库后调用，让运行中的 AI 服务立刻生效。 */
  applyAiConfig?: () => void;
  /** 打开「期刊信息」窗口。 */
  openJournalsWindow?: () => void;
  /** 打开「Top 期刊名单」窗口。 */
  openTopJournalsWindow?: () => void;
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

/** 回车即保存（数字类输入不再单独放按钮）。 */
function onEnter(element: DomElement, action: () => void): void {  element.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    action();
  });
}

/**
 * 模型选择用的 ▾ 菜单按钮。
 *
 * Zotero 的首选项文档是 XUL 文档，`<datalist>` 不会渲染下拉，所以这里用 XUL 的
 * `button[type=menu]` + `menupopup`：点开列出模型，选中后写回文本框（框仍可手改）。
 * 缺少 `createXULElement`（测试或非 chrome 环境）时返回 null，界面退化为纯手填。
 */
function createModelPicker(
  doc: DomDocument,
  readModels: () => readonly string[],
  onPick: (model: string) => void,
): { element: DomElement } | null {
  if (!doc.createXULElement) return null;
  const button = doc.createXULElement('button');
  button.setAttribute('type', 'menu');
  button.setAttribute('label', '▾');
  button.setAttribute('class', 'model-picker');
  button.setAttribute('aria-label', '选择模型');
  button.setAttribute('tooltiptext', '选择模型');
  const popup = doc.createXULElement('menupopup');
  button.append(popup);

  // 每次展开前重建，读取的是最新一次拉取结果。
  popup.addEventListener('popupshowing', () => {
    popup.replaceChildren();
    const models = readModels();
    if (!models.length) {
      const item = doc.createXULElement?.('menuitem');
      if (!item) return;
      item.setAttribute('label', '还没有可用模型，请先点「获取模型列表」');
      item.setAttribute('disabled', 'true');
      popup.append(item);
      return;
    }
    for (const model of models) {
      const item = doc.createXULElement?.('menuitem');
      if (!item) return;
      item.setAttribute('label', model);
      item.addEventListener('command', () => onPick(model));
      popup.append(item);
    }
  });

  return { element: button };
}

/**
 * 取某处要显示的提示：只保留最新一条。
 *
 * 设置面板会被反复操作（保存、获取模型、恢复默认…），如果每条都留着，
 * 区块会越堆越长；历史上限对用户没有价值。`scope` 传 null 表示"没有归属的全局消息"。
 */
export function latestMessage(messages: readonly UiMessage[], scope: MessageScope | null): UiMessage | null {
  const matching = messages.filter((message) => (scope ? message.scope === scope : !message.scope));
  return matching.length ? (matching[matching.length - 1] ?? null) : null;
}

export function mountSettingsWindow(options: SettingsWindowOptions): () => void {
  const doc = options.doc ?? currentDocument();
  if (!doc) return () => undefined;
  const controller = options.controller;
  // 首选项面板顶部只保留「恢复默认设置」按钮，状态行与日志区是可选的。
  const status = doc.getElementById('config-status');
  const root = requireElement(doc, 'sections');
  const messages = doc.getElementById('messages');
  const resetButton = requireElement(doc, 'btn-reset');

  const modulesHost = createElement(doc, 'div');
  const persistent = createPersistentSections(doc, controller, options);
  // 同一批节点只 append 一次；之后重画只替换模块区块。
  root.append(modulesHost, persistent.preferences, persistent.ai);

  const render = (model: SettingsFormModel): void => {
    if (status) setStatusLine(status, `${model.statusLine}${model.isDefault ? ' · 全部为默认配置' : ''}`);
    // 带归属的消息就地显示在对应区块，顶部只留全局消息（加载失败、恢复默认等）；只留最新一条。
    const global = latestMessage(model.messages, null);
    if (messages && global) renderMessages(doc, messages, [global]);
    renderModules(doc, modulesHost, controller, model);
    persistent.onModel(model);
  };

  resetButton.addEventListener('click', () => {
    void (async () => {
      await controller.resetAll();
      // 恢复默认后把持久区块的输入同步回模型值。
      persistent.syncInputs(controller.model);
    })();
  });

  const unsubscribe = controller.subscribe((model) => render(model));
  void controller.load();
  render(controller.model);
  return () => {
    unsubscribe();
    controller.dispose();
  };
}

/** 模块区块：每次都重建，复选框与顺序完全由模型决定。 */
function renderModules(
  doc: DomDocument,
  host: DomElement,
  controller: SettingsController,
  model: SettingsFormModel,
): void {
  host.replaceChildren();
  // 模块级提示（例如模板不合法）就地显示在模块区块最上面，不回到页面顶部；只留最新一条。
  const moduleMessage = latestMessage(model.messages, 'modules');
  if (moduleMessage) {
    const feedback = createElement(doc, 'div', { className: 'section-feedback' });
    feedback.append(
      createElement(doc, 'p', { text: moduleMessage.text, className: `message message-${moduleMessage.tone}` }),
    );
    host.append(feedback);
  }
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
            createElement(doc, 'p', {
              text: `模板问题：${field.templateIssues.join('；')}`,
              className: 'message message-error',
            }),
          );
        } else if (field.templateSample) {
          fieldBox.append(createElement(doc, 'p', { text: `样例：${field.templateSample}`, className: 'muted' }));
        }
      }
      section.append(fieldBox);
    }
    host.append(section);
  }
}

interface PersistentSections {
  preferences: DomElement;
  ai: DomElement;
  /** 每次模型变化时调用：只更新随模型变化的动态文案。 */
  onModel(model: SettingsFormModel): void;
  /** 外部改动（例如恢复默认）后把输入同步回模型值。 */
  syncInputs(model: SettingsFormModel): void;
}

function createPersistentSections(
  doc: DomDocument,
  controller: SettingsController,
  options: SettingsWindowOptions,
): PersistentSections {
  const preferences = createElement(doc, 'section', { className: 'section' });
  preferences.append(createElement(doc, 'h2', { text: '推荐、容器与期刊' }));
  const prefsFeedback = createElement(doc, 'div', { className: 'section-feedback' });
  prefsFeedback.hidden = true;
  preferences.append(prefsFeedback);

  const batch = input(doc, '', 'number');
  batch.setAttribute('min', '1');
  batch.setAttribute('max', '50');
  batch.setAttribute('aria-label', '每批推荐数量');
  const capacity = input(doc, '', 'number');
  capacity.setAttribute('min', '1');
  capacity.setAttribute('max', '500');
  capacity.setAttribute('aria-label', '新词容器容量');
  const usage = input(doc, '', 'number');
  usage.setAttribute('aria-label', '单批材料字符上限');
  const writeTags = checkbox(doc, '', false, (next) => {
    void controller.updatePreferences({ writeZoteroTags: next });
  });

  const saveBatch = (): void => {
    void controller.updatePreferences({ batchSize: Number.parseInt(batch.value, 10) });
  };
  const saveCapacity = (): void => {
    void controller.updatePreferences({ newTermCapacity: Number.parseInt(capacity.value, 10) });
  };
  const saveUsage = (): void => {
    const raw = usage.value.trim();
    void controller.updatePreferences({ usageLimitCharacters: raw === '' ? null : Number.parseInt(raw, 10) });
  };
  onEnter(batch, saveBatch);
  onEnter(capacity, saveCapacity);
  onEnter(usage, saveUsage);
  // 失焦也保存：用户填完直接点别处不会丢。
  batch.addEventListener('change', saveBatch);
  capacity.addEventListener('change', saveCapacity);
  usage.addEventListener('change', saveUsage);

  preferences.append(
    row(doc, { label: '每批推荐数量', control: batch, hint: '“开始推荐”一次显示的条数。' }),
    row(doc, { label: '新词容器容量', control: capacity, hint: '达到容量即暂停 AI 批次。' }),
    row(doc, { label: '单批材料字符上限', control: usage, hint: '留空表示不限制。' }),
    row(doc, { label: '写入 Zotero 标签（pe/ 命名空间）', toggle: writeTags }),
    row(doc, {
      label: 'Top 期刊名单',
      hint: '在独立窗口里按每行一条维护，用于判断 Top 期刊。',
      actions: [
        button(doc, '查看 Top 名单', () => {
          options.openTopJournalsWindow?.();
        }),
      ],
    }),
    row(doc, {
      label: '期刊信息',
      hint: '本地已收录的期刊及其分区、IF、简称与 Top；补全时优先用缓存，不必每篇重复查询。',
      actions: [
        button(doc, '查看期刊信息', () => {
          options.openJournalsWindow?.();
        }),
      ],
    }),
  );

  // —— AI ——
  const ai = createElement(doc, 'section', { className: 'section' });
  ai.append(createElement(doc, 'h2', { text: 'AI 供应商（AI总结 与 关键词标签共用）' }));
  ai.append(
    createElement(doc, 'p', {
      text:
        '选服务商 → 填接口地址 → 粘贴 API Key → 点「获取模型列表」即保存并读取可用模型。' +
        '密钥存进 Zotero 的系统凭据库，配置里只保留引用，界面与日志都不会出现密钥本体。',
      className: 'muted',
    }),
  );
  const aiFeedback = createElement(doc, 'div', { className: 'section-feedback' });
  aiFeedback.hidden = true;
  ai.append(aiFeedback);

  /** 把某个区块的消息渲染到它自己的位置上（只留最新一条，避免越点越长）。 */
  const renderScoped = (container: DomElement, messages: readonly UiMessage[], scope: MessageScope): void => {
    const message = latestMessage(messages, scope);
    container.replaceChildren();
    if (message) {
      container.append(
        createElement(doc, 'p', { text: message.text, className: `message message-${message.tone}` }),
      );
    }
    container.hidden = !message;
  };

  const providerSelect = createElement(doc, 'select', { className: 'provider-select' });
  for (const preset of AI_PROVIDER_PRESETS) {
    const option = createElement(doc, 'option', { text: preset.label });
    option.setAttribute('value', preset.id);
    providerSelect.append(option);
  }
  const providerHint = createElement(doc, 'small', { text: '', className: 'cell-hint' });

  const baseUrl = input(doc, '');
  baseUrl.setAttribute('placeholder', 'https://api.openai.com/v1');
  baseUrl.setAttribute('aria-label', '接口地址');

  const apiKey = input(doc, '', 'password');
  apiKey.setAttribute('placeholder', '粘贴 API Key（保存在系统凭据库）');
  apiKey.setAttribute('aria-label', 'API Key');
  const keyHint = createElement(doc, 'small', { text: '', className: 'cell-hint' });

  // 模型：只有一个可编辑文本框；▾ 打开原生菜单直接把模型名填进这个框。
  // （Zotero 的 XHTML 文档里 `datalist` 不渲染，所以用 XUL 菜单按钮。）
  const modelInput = input(doc, '');
  modelInput.setAttribute('placeholder', '模型名，例如 gpt-4o-mini');
  modelInput.setAttribute('aria-label', '模型');
  const modelControls = createElement(doc, 'div', { className: 'model-controls' });
  modelControls.append(modelInput);

  let models: string[] = [];
  const modelPicker = createModelPicker(doc, () => models, (chosen) => {
    modelInput.value = chosen;
    void persistAi();
  });
  if (modelPicker) modelControls.append(modelPicker.element);

  const modelHint = createElement(doc, 'small', { text: '', className: 'cell-hint' });

  const timeout = input(doc, '', 'number');
  timeout.setAttribute('aria-label', '超时（毫秒）');

  /** 当前服务商在凭据库里的引用；只存在内存，不显示原文本。 */
  let credentialRef: string | null = null;
  /** 服务商下拉是否已按模型初始化过（select 的 value 默认是第一项，不能靠它判断）。 */
  let providerInitialized = false;

  const persistAi = async (): Promise<void> => {
    await controller.setAiConfig({
      providerId: providerSelect.value,
      baseUrl: baseUrl.value.trim(),
      model: modelInput.value.trim(),
      timeoutMs: Number.parseInt(timeout.value, 10),
      credentialRef: credentialRef ?? undefined,
    });
    options.applyAiConfig?.();
  };

  const fetchModels = async (): Promise<void> => {
    const url = baseUrl.value.trim();
    if (!url) {
      modelHint.textContent = '先填写接口地址。';
      return;
    }
    // 输入框里可能是"已保存密钥的遮蔽文本"，那不是用户新输入的 Key。
    const typed = apiKey.value.trim();
    const secret = typed && typed !== keyMask ? typed : '';
    if (secret) {
      if (!options.saveCredential) {
        modelHint.textContent = '当前环境不支持保存密钥。';
        return;
      }
      modelHint.textContent = '正在保存密钥…';
      const saved = await options.saveCredential(providerSelect.value, secret);
      if (!saved.ok || !saved.credentialRef) {
        modelHint.textContent = saved.note ?? '保存密钥失败。';
        return;
      }
      credentialRef = saved.credentialRef;
      keyHint.textContent = '密钥已保存到系统凭据库。';
      // 保存后回填遮蔽文本，下次打开也能看出已有 Key。
      const masked = options.maskCredential
        ? await options.maskCredential(providerSelect.value).catch(() => null)
        : null;
      showKeyMask(masked);
    }
    if (!credentialRef) {
      keyHint.textContent = '还没有可用的密钥：请粘贴 API Key 后再点一次。';
      modelHint.textContent = '';
      return;
    }
    await persistAi();
    if (!options.listModels) {
      modelHint.textContent = '当前环境不支持自动获取模型，请直接手填模型名。';
      return;
    }
    modelHint.textContent = '正在获取模型列表…';
    try {
      const result = await options.listModels(url, credentialRef);
      if (!result.ok) {
        models = [];
        modelHint.textContent = result.note ?? '没有取到模型列表，可直接手填模型名。';
        return;
      }
      models = [...result.models];
      if (!modelInput.value.trim() && models[0]) modelInput.value = models[0];
      modelHint.textContent = `已获取 ${models.length} 个模型（点 ▾ 选择，或直接修改）。`;
      await persistAi();
    } catch (error) {
      modelHint.textContent = `获取模型列表失败：${error instanceof Error ? error.message : String(error)}`;
    }
  };

  const syncProviderHint = (providerId: string): void => {
    providerHint.textContent = aiProviderPreset(providerId)?.note ?? '';
  };

  /** 已保存密钥的遮蔽文本；输入框等于它时表示"只是占位显示"，不是用户新输入。 */
  let keyMask: string | null = null;

  /** 把遮蔽文本回填到 Key 输入框（可见，方便一眼看出有没有 Key）。 */
  const showKeyMask = (masked: string | null): void => {
    keyMask = masked;
    if (masked) {
      apiKey.setAttribute('type', 'text');
      apiKey.value = masked;
    } else {
      apiKey.setAttribute('type', 'password');
      apiKey.value = '';
    }
  };

  const syncCredentialState = async (providerId: string): Promise<void> => {
    const found = options.checkCredential
      ? await options.checkCredential(providerId).catch(() => null)
      : null;
    credentialRef = found;
    const masked =
      found && options.maskCredential ? await options.maskCredential(providerId).catch(() => null) : null;
    showKeyMask(masked);
    keyHint.textContent = found
      ? '该服务商已保存密钥；要更换就直接粘贴新的再点「获取模型列表」。'
      : '还没有保存密钥：粘贴 API Key 后点「获取模型列表」即保存。';
  };

  // 点进输入框就开始输入新 Key（清掉遮蔽文本）；没输入内容离开则恢复遮蔽文本。
  apiKey.addEventListener('focus', () => {
    if (!keyMask) return;
    keyMask = null;
    apiKey.setAttribute('type', 'password');
    apiKey.value = '';
  });
  apiKey.addEventListener('blur', () => {
    if (apiKey.value.trim()) return;
    void syncCredentialState(providerSelect.value);
  });

  providerSelect.addEventListener('change', () => {
    const preset = aiProviderPreset(providerSelect.value);
    if (preset?.baseUrl) baseUrl.value = preset.baseUrl;
    syncProviderHint(providerSelect.value);
    // 每个服务商一个凭据槽：切过去时看它自己有没有存过密钥。
    void syncCredentialState(providerSelect.value);
  });

  // 地址 / 模型 / 超时：回车或失焦即保存，不再单设按钮。
  onEnter(baseUrl, () => void persistAi());
  baseUrl.addEventListener('change', () => void persistAi());
  onEnter(modelInput, () => void persistAi());
  modelInput.addEventListener('change', () => void persistAi());
  onEnter(timeout, () => void persistAi());
  timeout.addEventListener('change', () => void persistAi());

  ai.append(
    row(doc, { label: '服务商', control: providerSelect, hints: [providerHint] }),
    row(doc, { label: '接口地址', control: baseUrl, hint: '仅 https，以 /v1 结尾。' }),
    row(doc, { label: 'API Key', control: apiKey, hints: [keyHint] }),
    row(doc, {
      label: '模型',
      control: modelControls,
      hints: [modelHint],
      actions: [
        button(doc, '获取模型列表', () => {
          void fetchModels();
        }),
      ],
    }),
    row(doc, { label: '超时（毫秒）', control: timeout, hint: '默认 60000。' }),
    row(doc, {
      actions: [
        button(doc, '测试连接', () => {
          void (async () => {
            await persistAi();
            await controller.testConnection();
          })();
        }),
      ],
    }),
  );

  return {
    preferences,
    ai,
    onModel(model) {
      renderScoped(prefsFeedback, model.messages, 'preferences');
      renderScoped(aiFeedback, model.messages, 'ai');
      // 只在没有本地编辑时跟随模型（避免覆盖用户正在输入的内容）。
      if (!baseUrl.value.trim()) baseUrl.value = model.preferences.ai.baseUrl;
      if (!modelInput.value.trim()) modelInput.value = model.preferences.ai.model;
      if (!timeout.value.trim()) timeout.value = String(model.preferences.ai.timeoutMs);
      if (!batch.value.trim()) batch.value = String(model.preferences.batchSize);
      if (!capacity.value.trim()) capacity.value = String(model.preferences.newTermCapacity);
      if (!usage.value.trim() && model.preferences.usageLimitCharacters !== null) {
        usage.value = String(model.preferences.usageLimitCharacters);
      }
      writeTags.checked = model.preferences.writeZoteroTags;
      if (!providerInitialized) {
        providerSelect.value = model.preferences.ai.providerId || guessProviderId(model.preferences.ai.baseUrl);
        syncProviderHint(providerSelect.value);
        providerInitialized = true;
        // 首次进入：按当前服务商查一次已保存的密钥状态。
        void syncCredentialState(providerSelect.value);
      }
    },
    syncInputs(model) {
      batch.value = String(model.preferences.batchSize);
      capacity.value = String(model.preferences.newTermCapacity);
      usage.value =
        model.preferences.usageLimitCharacters === null ? '' : String(model.preferences.usageLimitCharacters);
      writeTags.checked = model.preferences.writeZoteroTags;
      baseUrl.value = model.preferences.ai.baseUrl;
      modelInput.value = model.preferences.ai.model;
      timeout.value = String(model.preferences.ai.timeoutMs);
      providerSelect.value = model.preferences.ai.providerId || guessProviderId(model.preferences.ai.baseUrl);
      syncProviderHint(providerSelect.value);
      providerInitialized = true;
    },
  };
}
