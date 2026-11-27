import type { FieldId } from '../../contracts/settings.js';
import { AI_PROVIDER_PRESETS, aiProviderPreset, guessProviderId } from '../ai-providers.js';
import type { SettingsController, SettingsFormModel } from '../settings-state.js';
import type { DomDocument, DomElement } from './dom-types.js';
import { currentDocument, requireElement } from './dom-types.js';
import type { MessageScope, UiMessage } from '../messages.js';
import { createElement, renderMessages, setStatusLine } from './shared.js';
import { SOURCE_CREDENTIAL_FIELDS, type SourceCredentialAccess } from '../source-credentials.js';
import type {InstitutionAccess} from '../institution-access.js';
import {institutionSettings,disposeInstitutionSettings} from './institution-settings.js';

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
  institutionAccess?:InstitutionAccess;
  openExternal?:(url:string)=>void;
  sourceCredentials?:SourceCredentialAccess;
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
  openKeywordListWindow?: () => void;
}


interface RowOptions {
  labelNode?:DomElement;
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
  } else if(options.labelNode) {
    body.append(options.labelNode);
  } else if (options.label) {
    body.append(createElement(doc, 'label', { text: options.label, className: 'row-label' }));
  }
  if (options.control) body.append(options.control);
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
  const sourceKeys=createElement(doc,'section');sourceKeys.setAttribute('id','source-api-keys');
  sourceKeys.append(createElement(doc,'h2',{text:'学术数据索引API Key'}));
  sourceKeys.append(createElement(doc,'p',{text:'注册并获取对应站点的APIKey以提高抓取成功率'}));
  let disposed=false;
  for(const provider of SOURCE_CREDENTIAL_FIELDS){
    const key=input(doc,'','password');key.setAttribute('id',`source-key-${provider.id}`);key.setAttribute('autocomplete','off');key.setAttribute('aria-label',provider.label);
    const feedback=createElement(doc,'span');
    feedback.setAttribute('id',`source-key-status-${provider.id}`);
    feedback.setAttribute('role','status');
    feedback.setAttribute('aria-live','polite');
    feedback.setAttribute('style','display:inline-block;min-width:1.5em;text-align:center');
    const show=(symbol:string,message:string)=>{
      if(disposed)return;
      feedback.textContent=symbol;feedback.title=message;feedback.setAttribute('aria-label',message);
    };
    let hasSaved=false,busy=false;
    const refresh=async()=>{
      const mask=await options.sourceCredentials?.masked(provider.id);
      if(!disposed){hasSaved=!!mask;key.setAttribute('placeholder',mask??'未设置');}
    };
    const saveKey=()=>{
      if(busy||disposed)return;
      if(!key.value.trim()&&!hasSaved){show('x','请输入 API Key');return;}
      void(async()=>{
        busy=true;key.disabled=true;
        let saved=false;
        show('…','正在保存并验证');
        try {
          const access=options.sourceCredentials;
          if(!access)throw Error('密钥存储不可用');
          if(key.value.trim())await access.save(provider.id,key.value);
          saved=true;key.value='';await refresh();
          const result=await access.validate(provider.id);
          show(result.status==='valid'?'√':result.status==='invalid'?'x':'?',result.message);
        }catch{show(saved?'?':'x',saved?'已保存；暂时无法验证，请稍后按回车重试':'保存失败，请重新输入或稍后重试');}
        finally{busy=false;key.disabled=false;}
      })();
    };
    key.addEventListener('input',()=>{show('','');});
    onEnter(key,saveKey);
    const link=createElement(doc,'a',{text:provider.label,className:'row-label'});
    link.setAttribute('href',provider.signupUrl);
    link.setAttribute('target','_blank');
    link.setAttribute('rel','noopener noreferrer');
    link.setAttribute('style','color:inherit;text-decoration:underline;font-weight:400;white-space:nowrap');
    link.title='打开注册或 API Key 申请页面';
    link.addEventListener('click',event=>{
      if(options.openExternal){event.preventDefault();options.openExternal(provider.signupUrl);}
    });
    sourceKeys.append(row(doc,{labelNode:link,control:key,actions:[feedback]}));
    void refresh().then(()=>{if(hasSaved&&!busy&&!key.value)show('?','已保存，按回车验证');}).catch(()=>show('?','读取状态失败'));
  }
  root.append(sourceKeys,modulesHost, persistent.preferences, persistent.ai);

  const render = (model: SettingsFormModel): void => {
    if (status) setStatusLine(status, `${model.statusLine}${model.isDefault ? ' · 全部为默认配置' : ''}`);
    // 带归属的消息就地显示在对应区块，顶部只留全局消息（加载失败、恢复默认等）；只留最新一条。
    const global = latestMessage(model.messages, null);
    if (messages && global) renderMessages(doc, messages, [global]);
    renderModules(doc, modulesHost, controller, model,options.institutionAccess);
    persistent.onModel(model);
  };

  resetButton.addEventListener('click', () => {
    void (async () => {
      options.institutionAccess?.write({provider:'none',openDoi:true,loginUrl:'',proxyTemplate:''});
      await controller.resetAll();
      // 恢复默认后把持久区块的输入同步回模型值。
      persistent.syncInputs(controller.model);
    })();
  });

  const unsubscribe = controller.subscribe((model) => render(model));
  void controller.load();
  return () => {
    disposed=true;
    disposeInstitutionSettings(options.institutionAccess);
    options.institutionAccess?.cst?.cancelAuthenticationTest();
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
  institutionAccess?:InstitutionAccess,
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
    for (const field of module.fields) {
      const fieldBox = createElement(doc, 'div', { className: 'field' });
      if (module.fields.length > 1) fieldBox.append(createElement(doc, 'h3', { text: field.label }));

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
      if (field.field !== 'partition') fieldBox.append(list);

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
          const preview = createElement(doc, 'div', { className: 'template-preview-row' });
          const sample = createElement(doc, 'div', { text: field.templateSample, className: 'template-sample template-preview-box' });
          const legend = createElement(doc, 'div', { className: 'template-fields' });
          for (const text of ['中科院大类：{cas_major}', '中科院小类：{cas_minor}', 'JCR 分区：{jcr_quartile}']) legend.append(createElement(doc, 'span', { text }));
          preview.append(sample, legend); fieldBox.append(preview);
        }
      }
      section.append(fieldBox);
    }
    if(module.moduleId==='fulltext'&&institutionAccess)section.append(institutionSettings(doc,institutionAccess));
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
  const usage = input(doc, '', 'number');
  usage.setAttribute('aria-label', '单篇材料字符上限');

  const saveBatch = (): void => {
    void controller.updatePreferences({ batchSize: Number.parseInt(batch.value, 10) });
  };
  const saveUsage = (): void => {
    const raw = usage.value.trim();
    void controller.updatePreferences({ usageLimitCharacters: raw === '' ? null : Number.parseInt(raw, 10) });
  };
  onEnter(batch, saveBatch);
  onEnter(usage, saveUsage);
  // 失焦也保存：用户填完直接点别处不会丢。
  batch.addEventListener('change', saveBatch);
  usage.addEventListener('change', saveUsage);

  preferences.append(
    row(doc, { label: '每批推荐数量', control: batch, hint: '“开始推荐”一次显示的条数。' }),
    row(doc, { label: '单篇材料字符上限', control: usage, hint: '一次 AI 请求只发一篇文献的标题与摘要（含可选全文），多篇不会相加；留空表示不限制。' }),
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
    row(doc, { label: '关键词列表', actions: [button(doc, '查看关键词', () => options.openKeywordListWindow?.())] }),
  );

  // —— AI ——
  const ai = createElement(doc, 'section', { className: 'section' });
  ai.append(createElement(doc, 'h2', { text: 'AI 供应商' }));
  const aiFeedback = createElement(doc, 'div', { className: 'section-feedback' });
  aiFeedback.hidden = true;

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

  const nativeProvider = Boolean(doc.createXULElement);
  const providerSelect = doc.createXULElement?.('menulist') ?? createElement(doc, 'select');
  providerSelect.setAttribute('class', 'provider-select');
  const providerOptions = doc.createXULElement?.('menupopup') ?? providerSelect;
  if (nativeProvider) providerSelect.append(providerOptions);
  for (const preset of AI_PROVIDER_PRESETS) {
    const option = doc.createXULElement?.('menuitem') ?? createElement(doc, 'option', { text: preset.label });
    if (nativeProvider) option.setAttribute('label', preset.label);
    option.setAttribute('value', preset.id);
    providerOptions.append(option);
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
    const preset = aiProviderPreset(providerSelect.value);
    if (preset?.baseUrl) baseUrl.value = preset.baseUrl;
    await controller.setAiConfig({
      providerId: providerSelect.value,
      baseUrl: baseUrl.value.trim(),
      model: modelInput.value.trim(),
      timeoutMs: Number.parseInt(timeout.value, 10),
      credentialRef: credentialRef ?? undefined,
    });
    options.applyAiConfig?.();
  };

  let modelRequest: Promise<boolean> | null = null;
  const fetchModels = (): Promise<boolean> => {
    if (modelRequest) return modelRequest;
    modelRequest = loadModels().catch(() => { modelHint.textContent = '保存配置或获取模型失败，请检查连接后重试。'; return false; }).finally(() => { modelRequest = null; });
    return modelRequest;
  };
  const loadModels = async (): Promise<boolean> => {
    const providerId = providerSelect.value;
    const url = baseUrl.value.trim();
    if (!url) {
      modelHint.textContent = '先填写接口地址。';
      return false;
    }
    // 输入框里可能是"已保存密钥的遮蔽文本"，那不是用户新输入的 Key。
    const typed = apiKey.value.trim();
    const secret = typed && typed !== keyMask ? typed : '';
    if (secret) {
      if (!options.saveCredential) {
        modelHint.textContent = '当前环境不支持保存密钥。';
        return false;
      }
      modelHint.textContent = '正在保存密钥…';
      const saved = await options.saveCredential(providerId, secret);
      if (providerSelect.value !== providerId) return false;
      if (!saved.ok || !saved.credentialRef) {
        modelHint.textContent = saved.note ?? '保存密钥失败。';
        return false;
      }
      credentialRef = saved.credentialRef;
      keyHint.textContent = '密钥已保存到系统凭据库。';
      // 保存后回填遮蔽文本，下次打开也能看出已有 Key。
      const masked = options.maskCredential
        ? await options.maskCredential(providerId).catch(() => null)
        : null;
      if (providerSelect.value !== providerId) return false;
      showKeyMask(masked);
    }
    if (!credentialRef) {
      keyHint.textContent = '还没有可用的密钥：请粘贴 API Key 后再点一次。';
      modelHint.textContent = '';
      return false;
    }
    await persistAi();
    if (!options.listModels) {
      modelHint.textContent = '当前环境不支持自动获取模型，请直接手填模型名。';
      return false;
    }
    modelHint.textContent = '正在获取模型列表…';
    try {
      const result = await options.listModels(url, credentialRef);
      if (providerSelect.value !== providerId || baseUrl.value.trim() !== url) return false;
      if (!result.ok) {
        models = [];
        modelHint.textContent = result.note ?? '没有取到模型列表，可直接手填模型名。';
        return false;
      }
      models = [...result.models];
      if (models[0] && (!modelInput.value.trim() || (providerId === 'opencode-go' && !models.includes(modelInput.value.trim())))) modelInput.value = models[0];
      modelHint.textContent = `已获取 ${models.length} 个模型（点 ▾ 选择，或直接修改）。`;
      await persistAi();
      return true;
    } catch (error) {
      modelHint.textContent = '获取模型列表失败，请检查网络或代理后重试。';
      return false;
    }
  };

  const syncProviderHint = (providerId: string): void => {
    providerHint.textContent = aiProviderPreset(providerId)?.note ?? '';
    const preset = aiProviderPreset(providerId);
    baseUrl.disabled = Boolean(preset?.baseUrl);
    if (preset?.baseUrl) baseUrl.value = preset.baseUrl;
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
    if (providerSelect.value !== providerId) return;
    credentialRef = found;
    const masked =
      found && options.maskCredential ? await options.maskCredential(providerId).catch(() => null) : null;
    if (providerSelect.value !== providerId) return;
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
    if (apiKey.value.trim() && apiKey.value.trim() !== keyMask) { void fetchModels(); return; }
    if (apiKey.value.trim()) return;
    void syncCredentialState(providerSelect.value);
  });
  onEnter(apiKey, () => { void fetchModels(); });

  providerSelect.addEventListener(nativeProvider ? 'command' : 'change', () => {
    const preset = aiProviderPreset(providerSelect.value);
    if (preset?.baseUrl) baseUrl.value = preset.baseUrl;
    syncProviderHint(providerSelect.value);
    // 每个服务商一个凭据槽：切过去时看它自己有没有存过密钥。
    const selectedProvider = providerSelect.value;
    credentialRef = null;
    showKeyMask(null);
    models = [];
    modelInput.value = '';
    void syncCredentialState(selectedProvider).then(() => {
      if (providerSelect.value === selectedProvider) void persistAi();
    });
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
            const blocked = () => {
              aiFeedback.replaceChildren(createElement(doc, 'p', {text:`未发送连接测试：${modelHint.textContent || keyHint.textContent || '请先获取或填写模型。'}`,className:'message message-error'}));
              aiFeedback.hidden = false;
            };
            if ((apiKey.value.trim() && apiKey.value.trim() !== keyMask) || !modelInput.value.trim()) {
              if (!await fetchModels()) { blocked(); return; }
            } else if (modelRequest && !await modelRequest) { blocked(); return; }
            if (!modelInput.value.trim()) { modelHint.textContent = '请先获取或填写模型，再测试连接。'; return; }
            await persistAi();
            await controller.testConnection();
          })();
        }),
      ],
    }),
  );

  ai.append(aiFeedback);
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
      if (!usage.value.trim() && model.preferences.usageLimitCharacters !== null) {
        usage.value = String(model.preferences.usageLimitCharacters);
      }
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
      usage.value =
        model.preferences.usageLimitCharacters === null ? '' : String(model.preferences.usageLimitCharacters);
      baseUrl.value = model.preferences.ai.baseUrl;
      modelInput.value = model.preferences.ai.model;
      timeout.value = String(model.preferences.ai.timeoutMs);
      providerSelect.value = model.preferences.ai.providerId || guessProviderId(model.preferences.ai.baseUrl);
      syncProviderHint(providerSelect.value);
      providerInitialized = true;
    },
  };
}
