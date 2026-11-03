import { createSettingsController, createMemoryPreferenceStore } from '../../ui/settings-state.js';
import { mountSettingsWindow } from '../../ui/dom/settings-window.js';
import { currentDocument, type DomDocument, type DomElement } from '../../ui/dom/dom-types.js';
import type { ServiceMap } from '../../contracts/services.js';
import type { UiPreferenceStore } from '../../ui/settings-state.js';
import { mountCloudSyncSettings, type CloudSyncSettingsHandle } from './cloud-sync-settings.js';

/**
 * 首选项面板脚本。
 *
 * 两个必须处理的坑：
 * 1. 面板以 XHTML **片段**方式加载，注入的脚本可能先于片段插入 DOM：此时
 *    `getElementById` 全为 null，直接挂载会抛错，界面永远停在"正在加载设置…"。
 *    所以先等容器出现，再挂载。
 * 2. 片段拿不到 `openDialog` 的 arguments，服务从插件挂出来的句柄取：优先共享
 *    `Zotero` 单例（`Zotero.paperEnricherApp`），其次主窗口的 `PaperEnricherApp`，
 *    再退到 `Services.wm`。取不到时把看到的环境写进状态行与 `pane-debug.log`。
 */

interface PaneApp {
  institutionAccess?:import('../../ui/institution-access.js').InstitutionAccess;
  openExternal?:(url:string)=>void;
  sourceCredentials?:import('../../ui/source-credentials.js').SourceCredentialAccess;
  cloudSyncSettings?: CloudSyncSettingsHandle;
  services: ServiceMap;
  preferenceStore: UiPreferenceStore;
  /** 拉取服务商可用模型；由装配层提供。 */
  listModels?: (baseUrl: string, credentialRef: string | null) => Promise<{
    ok: boolean;
    models: string[];
    note: string | null;
  }>;
  /** 保存/清除密钥到系统凭据库。 */
  aiCredential?: {
    refFor(providerId: string): string;
    save(providerId: string, secret: string): Promise<string>;
    clear(providerId: string): Promise<void>;
    check(providerId: string): Promise<string | null>;
    masked(providerId: string): Promise<string | null>;
  };
  /** 落库后让运行中的 AI 服务改用新配置。 */
  applyAiConfig?: () => void;
  /** 打开「期刊信息」窗口。 */
  openJournalsWindow?: () => void;
  /** 打开「Top 期刊名单」窗口。 */
  openTopJournalsWindow?: () => void;
  openKeywordListWindow?: () => void;
}

const MOUNT_FLAG = '__paperEnricherPaneMounted';

type Scope = Record<string, unknown>;

/** 面板脚本可能在 sandbox 里：`globalThis` 与 `document.defaultView` 都试一遍。 */
function scopesOf(doc: DomDocument | null): Scope[] {
  const list: Scope[] = [globalThis as unknown as Scope];
  const view = (doc as unknown as { defaultView?: Scope } | null)?.defaultView;
  if (view && view !== (globalThis as unknown as Scope)) list.push(view);
  return list;
}

function looksLikeApp(value: unknown): value is PaneApp {
  return Boolean(value && typeof value === 'object' && (value as PaneApp).services);
}

/**
 * 取插件实例。四条通道依次尝试，因为面板脚本的运行环境不由我们控制：
 * 1. 共享 `Zotero` 单例上的句柄（最可靠，与窗口生命周期无关）；
 * 2. 主窗口上的 `PaperEnricherApp`；
 * 3. 通过 `Services.wm` 直接找主窗口；
 * 4. 通过 `document.defaultView.opener` → 主窗口。
 */
function appFromScope(scope: Scope | null | undefined): PaneApp | null {
  if (!scope) return null;
  const zotero = scope.Zotero as
    | { paperEnricherApp?: unknown; getMainWindow?(): unknown }
    | undefined;
  if (looksLikeApp(zotero?.paperEnricherApp)) return zotero.paperEnricherApp;
  const mainWindow = safeCall(() => zotero?.getMainWindow?.()) as Scope | null | undefined;
  if (looksLikeApp(mainWindow?.PaperEnricherApp)) return mainWindow.PaperEnricherApp;

  const services = scope.Services as
    | { wm?: { getMostRecentWindow?(type: string): unknown } }
    | undefined;
  const viaServices = safeCall(() => services?.wm?.getMostRecentWindow?.('navigator:browser')) as
    | Scope
    | null
    | undefined;
  if (looksLikeApp(viaServices?.PaperEnricherApp)) return viaServices.PaperEnricherApp;

  const opener = (scope.opener ?? (scope.window as Scope | undefined)?.opener) as Scope | undefined;
  if (looksLikeApp(opener?.PaperEnricherApp)) return opener.PaperEnricherApp;
  return null;
}

function safeCall(fn: () => unknown): unknown {
  try {
    return fn();
  } catch {
    return null;
  }
}

function resolveApp(doc: DomDocument | null): PaneApp | null {
  for (const scope of scopesOf(doc)) {
    const app = safeCall(() => appFromScope(scope)) as PaneApp | null;
    if (looksLikeApp(app)) return app;
  }
  return null;
}

/** 取不到实例时把"看到了什么"报出来，便于下一次一眼定位（不上报任何数据）。 */
function describeEnvironment(doc: DomDocument | null): string {
  const parts: string[] = [];
  for (const scope of scopesOf(doc)) {
    const zotero = scope.Zotero as { paperEnricherApp?: unknown; getMainWindow?(): unknown } | undefined;
    const hasZotero = typeof zotero === 'object' && zotero !== null;
    const shared = hasZotero && zotero?.paperEnricherApp ? '有' : '无';
    const main = hasZotero && safeCall(() => zotero?.getMainWindow?.()) ? '有' : '无';
    parts.push(
      `${scope === (globalThis as unknown as Scope) ? 'globalThis' : 'document.defaultView'}: ` +
        `Zotero=${hasZotero ? 'object' : String(zotero)} 共享句柄=${shared} 主窗口=${main}`,
    );
  }
  return parts.join('；');
}

/** 插件可能还在初始化；先把实例等出来，再决定报错。 */
async function waitForApp(doc: DomDocument | null, timeoutMs = 3000): Promise<PaneApp | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const app = resolveApp(doc);
    if (app) return app;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function setStatus(doc: DomDocument | null, text: string): void {
  const node = doc?.getElementById('config-status');
  if (node) node.textContent = text;
}

/** 排障落盘：面板状态行可能看不全，同时把诊断写进数据目录（不含任何文库内容）。 */
function logDiagnostic(doc: DomDocument | null, text: string): void {
  for (const scope of scopesOf(doc)) {
    const zotero = scope.Zotero as
      | {
          DataDirectory?: { dir?: string };
          File?: { putContentsAsync?(path: string, data: string): Promise<unknown> };
        }
      | undefined;
    const dir = zotero?.DataDirectory?.dir;
    if (!zotero?.File?.putContentsAsync || !dir) continue;
    const separator = dir.includes('\\') ? '\\' : '/';
    const path = `${dir}${separator}paper-enricher${separator}pane-debug.log`;
    try {
      void zotero.File.putContentsAsync(path, `${new Date().toISOString()} ${text}\n`).catch(() => {});
    } catch {
      // 写不了就只留状态行
    }
    return;
  }
}

/** 轮询等待片段插入完成。 */
function waitForElement(doc: DomDocument | null, id: string, timeoutMs = 5000): Promise<DomElement | null> {
  return new Promise((resolve) => {
    if (!doc) {
      resolve(null);
      return;
    }
    const started = Date.now();
    const tick = (): void => {
      const found = doc.getElementById(id);
      if (found) {
        resolve(found);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        resolve(null);
        return;
      }
      setTimeout(tick, 100);
    };
    tick();
  });
}

async function main(): Promise<void> {
  const doc = currentDocument();
  if (!doc) return;

  const container = await waitForElement(doc, 'sections');
  if (!container) {
    setStatus(doc, '界面未加载：找不到设置容器。请关闭设置窗口后重试；若持续出现，请重新安装插件。');
    return;
  }

  const withFlag = doc as unknown as Record<string, unknown>;
  if (withFlag[MOUNT_FLAG]) return;

  const app = await waitForApp(doc);
  if (!app) {
    const diagnostic = describeEnvironment(doc);
    setStatus(
      doc,
      `插件尚未就绪：请关闭本窗口后重新打开设置，或重新启用插件。（${diagnostic}）`,
    );
    logDiagnostic(doc, `未就绪：${diagnostic}`);
    return;
  }

  try {
    withFlag[MOUNT_FLAG] = true;
    const controller = createSettingsController({
      settings: app.services.settings,
      preferences: app.preferenceStore ?? createMemoryPreferenceStore(),
      ai: app.services.ai,
    });
    const disposeSettings=mountSettingsWindow({
      controller,
      doc,
      sourceCredentials:app.sourceCredentials,
      institutionAccess:app.institutionAccess,
      openExternal:app.openExternal,
      listModels: (baseUrl, credentialRef) =>
        app.listModels
          ? app.listModels(baseUrl, credentialRef)
          : Promise.resolve({ ok: false, models: [], note: '当前环境不支持自动获取模型' }),
      saveCredential: async (providerId, secret) => {
        if (!app.aiCredential) return { ok: false, credentialRef: null, note: '当前环境不支持保存密钥' };
        try {
          const credentialRef = await app.aiCredential.save(providerId, secret);
          return { ok: true, credentialRef, note: null };
        } catch (error) {
          return {
            ok: false,
            credentialRef: null,
            note: `保存失败：${error instanceof Error ? error.message : String(error)}`,
          };
        }
      },
      clearCredential: (providerId) => app.aiCredential?.clear(providerId) ?? Promise.resolve(),
      checkCredential: (providerId) =>
        app.aiCredential ? app.aiCredential.check(providerId) : Promise.resolve(null),
      maskCredential: (providerId) =>
        app.aiCredential ? app.aiCredential.masked(providerId) : Promise.resolve(null),
      applyAiConfig: () => app.applyAiConfig?.(),
      openJournalsWindow: () => app.openJournalsWindow?.(),
      openTopJournalsWindow: () => app.openTopJournalsWindow?.(),
      openKeywordListWindow: () => app.openKeywordListWindow?.(),
    });
    const settingsView=(doc as unknown as {defaultView?:{addEventListener(type:string,listener:()=>void):void}}).defaultView;
    settingsView?.addEventListener('unload',disposeSettings);
    await controller.load();
    if (app.cloudSyncSettings) {
      const dispose = mountCloudSyncSettings(doc, container, app.cloudSyncSettings);
      const view = (doc as unknown as { defaultView?: { addEventListener(type: string, listener: () => void, options?: { once: boolean }): void } }).defaultView;
      view?.addEventListener('unload', dispose, { once: true });
    }
  } catch (error) {
    withFlag[MOUNT_FLAG] = false;
    const message = error instanceof Error ? error.message : String(error);
    setStatus(doc, `设置加载失败：${message}`);
    (globalThis as { Zotero?: { logError?(value: unknown): void } }).Zotero?.logError?.(error);
  }
}

void main();
