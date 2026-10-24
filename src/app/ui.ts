import type { CollectionRef, ItemRef } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import type { ServiceMap } from '../contracts/services.js';
import type { JobLogger } from '../contracts/logging.js';
import {
  MENU_CONTRIBUTIONS,
  TOOLS_MENU_CONTRIBUTIONS,
  WINDOW_DESCRIPTORS,
  menuItemsFor,
  type MenuContribution,
  type MenuContext,
  type UiWindowKind,
} from '../ui/contributions.js';
import type { UiPreferenceStore } from '../ui/settings-state.js';
import type { RuntimeMainWindow, RuntimeXulDocument, RuntimeXulElement, RuntimeZotero } from './runtime.js';
import { collectLocalMaterials, toAiWindowItems, titlesOf } from './material.js';
import type { PdfTextSource } from '../modules/abstract/index.js';

export const ITEM_MENU_ID = 'zotero-itemmenu';
export const COLLECTION_MENU_ID = 'zotero-collectionmenu';
export const TOOLS_MENU_ID = 'menu_ToolsPopup';
/** 工具菜单里的「开发者」子菜单（Zotero 自带）。 */
export const DEVELOPER_MENU_ID = 'developer-menu';
/** 外部 Agent 接入的二级菜单。 */
export const AGENT_SUBMENU_ID = 'paper-enricher-agent-menu';
export const AGENT_SUBMENU_POPUP_ID = 'paper-enricher-agent-menu-popup';
export const AGENT_SUBMENU_LABEL = 'AI 接入';

const WINDOW_BASE = 'chrome://paper-enricher/';

export interface MenuScope {
  items: ItemRef[];
  collection: CollectionRef | null;
  includeSubcollections: boolean;
}

/** 菜单项由其它集成方（例如 13 的 `UiContribution`）提供描述符，本模块只负责装配。 */
export interface ExtraToolMenuItem {
  id: string;
  label: string;
  /** 描述符来源，便于测试断言与排障。 */
  contributionId: string;
  onCommand(window: RuntimeMainWindow): void;
}

export interface UiBridgeOptions {
  zotero: RuntimeZotero;
  services: ServiceMap;
  preferences: UiPreferenceStore;
  logger: JobLogger;
  pdfText: PdfTextSource;
  createContext: (jobId: string) => JobContext;
  /** 每次注册窗口时求值，允许菜单项在启动后变化（13 的运行时在模块启动时创建）。 */
  extraTools?: () => readonly ExtraToolMenuItem[];
  /** 追加到窗口参数里的内容（例如 13 的设置区块描述符）。 */
  extraWindowArgs?: () => Record<string, unknown>;
}

interface WindowBinding {
  window: RuntimeMainWindow;
  nodes: RuntimeXulElement[];
  listeners: Array<{ element: RuntimeXulElement; type: string; handler: () => void }>;
}

/**
 * 菜单与窗口接线。
 *
 * 菜单项完全来自 `src/ui/contributions.ts` 的描述符（文献右键 / 收藏夹右键 / 工具菜单），
 * 本文件只做 Zotero DOM 装配，不写任何界面逻辑。
 *
 * 使用原生 `menupopup` 元素而不是 `Zotero.MenuManager`，原因：
 * MenuManager 的菜单项只支持 `l10nID`（要求把 FTL 注册进主窗口的 DOMLocalization），
 * 而本项目的文案由 `MENU_CONTRIBUTIONS[].label` 直接给出；用 DOM 装配可以保证
 * 文案与描述符一致，且不引入未被验证的 l10n 注册路径。
 */
export function createUiBridge(options: UiBridgeOptions) {
  const bindings = new Map<RuntimeMainWindow, WindowBinding>();

  const createMenuitem = (doc: RuntimeXulDocument, id: string, label: string, contributionId: string): RuntimeXulElement => {
    const element = doc.createXULElement
      ? doc.createXULElement('menuitem')
      : doc.createElement('menuitem');
    element.setAttribute('id', id);
    element.setAttribute('label', label);
    element.setAttribute('data-paper-enricher', contributionId);
    return element;
  };

  const createSeparator = (doc: RuntimeXulDocument, id: string): RuntimeXulElement => {
    const element = doc.createXULElement
      ? doc.createXULElement('menuseparator')
      : doc.createElement('menuseparator');
    element.setAttribute('id', id);
    return element;
  };

  const selectedItems = (win: RuntimeMainWindow): ItemRef[] => {
    const items = win.ZoteroPane?.getSelectedItems?.() ?? [];
    return items
      .filter((item) => item && item.isRegularItem())
      .map((item) => ({ libraryId: item.libraryID, itemKey: item.key }));
  };

  const selectedCollection = (win: RuntimeMainWindow): CollectionRef | null => {
    const raw = win.ZoteroPane?.getSelectedCollection?.(false);
    if (!raw || typeof raw !== 'object') return null;
    return { libraryId: raw.libraryID, collectionKey: raw.key };
  };

  const collectionItems = async (
    collection: CollectionRef,
    includeSubcollections: boolean,
    ctx: JobContext,
  ): Promise<ItemRef[]> => {
    const port = options.services.storage.collections;
    if (!port) {
      options.logger.warn('storage.collections 未提供，收藏夹条目无法枚举', { collection: collection.collectionKey });
      return [];
    }
    const result = await port.listCollectionItems(collection, { includeSubcollections }, ctx);
    if (result.status !== 'success' || !result.value) {
      options.logger.warn('收藏夹条目枚举失败', { note: result.note ?? result.error?.message ?? null });
      return [];
    }
    return result.value;
  };

  const openWindow = async (
    contribution: MenuContribution,
    win: RuntimeMainWindow,
    context: MenuContext,
    requireScope = true,
  ): Promise<void> => {
    const descriptor = WINDOW_DESCRIPTORS[contribution.window];
    const ctx = options.createContext(`window-${contribution.window}`);
    const collection = requireScope && context === 'collection' ? selectedCollection(win) : null;
    const items = requireScope
      ? context === 'collection'
        ? collection
          ? await collectionItems(collection, false, ctx)
          : []
        : selectedItems(win)
      : [];

    if (requireScope && !items.length && !collection) {
      win.alert?.('请先选择文献或收藏夹。');
      return;
    }

    const materials = await collectLocalMaterials(items, ctx, {
      services: options.services,
      pdfText: options.pdfText,
    });
    const preferences = await options.preferences.read();
    const titles = titlesOf(materials);
    const args = {
      kind: contribution.window,
      services: options.services,
      preferences,
      preferenceStore: options.preferences,
      // 扫描窗口读 items/collection/mode；推荐窗口读 seeds/collection/batchSize。
      items,
      collection,
      mode: context === 'collection' ? 'collection' : 'selected_items',
      includeSubcollections: false,
      batchSize: preferences.batchSize,
      seeds: items.map((item) => ({ item, label: titles[`${item.libraryId}/${item.itemKey}`] })),
      titles,
      aiItems: toAiWindowItems(materials),
      ...(options.extraWindowArgs?.() ?? {}),
    };

    const url = `${WINDOW_BASE}${descriptor.contentPath}`;
    const features = `chrome,centerscreen,resizable=yes,width=${descriptor.width},height=${descriptor.height}`;
    if (!win.openDialog) {
      options.logger.warn('窗口不支持 openDialog，无法打开界面', { kind: contribution.window });
      return;
    }
    win.openDialog(url, descriptor.id, features, args);
  };

  const registerForMenu = (
    doc: RuntimeXulDocument,
    popupId: string,
    context: MenuContext,
    contributions: readonly MenuContribution[],
    win: RuntimeMainWindow,
    binding: WindowBinding,
  ): void => {
    const popup = doc.getElementById(popupId);
    if (!popup) {
      options.logger.warn('未找到菜单弹层，跳过注册', { popupId });
      return;
    }
    if (!contributions.length) return;
    const separator = createSeparator(doc, `pe-menu-sep-${context}`);
    popup.appendChild(separator);
    binding.nodes.push(separator);

    for (const contribution of contributions) {
      const id = `${contribution.id}-${context}`;
      if (doc.getElementById(id)) continue;
      const menuitem = createMenuitem(doc, id, contribution.label, contribution.id);
      const handler = (): void => {
        void openWindow(contribution, win, context).catch((error: unknown) => {
          options.logger.error('打开窗口失败', { error: error instanceof Error ? error.message : String(error) });
          options.zotero.logError?.(error);
        });
      };
      menuitem.addEventListener?.('command', handler);
      popup.appendChild(menuitem);
      binding.nodes.push(menuitem);
      binding.listeners.push({ element: menuitem, type: 'command', handler });
    }
  };

  const toolsContributions = TOOLS_MENU_CONTRIBUTIONS;

  const registerWindow = (win: RuntimeMainWindow): void => {
    if (bindings.has(win)) return;
    const binding: WindowBinding = { window: win, nodes: [], listeners: [] };
    bindings.set(win, binding);
    const doc = win.document;
    registerForMenu(doc, ITEM_MENU_ID, 'item', menuItemsFor('item'), win, binding);
    registerForMenu(doc, COLLECTION_MENU_ID, 'collection', menuItemsFor('collection'), win, binding);
    for (const contribution of toolsContributions) {
      const popup = doc.getElementById(TOOLS_MENU_ID);
      if (!popup) continue;
      const id = `${contribution.id}-tools`;
      if (doc.getElementById(id)) continue;
      const menuitem = createMenuitem(doc, id, contribution.label, contribution.id);
      const handler = (): void => {
        void openWindow(contribution, win, 'item', contribution.window !== 'settings').catch((error: unknown) => {
          options.logger.error('打开设置窗口失败', { error: error instanceof Error ? error.message : String(error) });
          options.zotero.logError?.(error);
        });
      };
      menuitem.addEventListener?.('command', handler);
      popup.appendChild(menuitem);
      binding.nodes.push(menuitem);
      binding.listeners.push({ element: menuitem, type: 'command', handler });
    }

    // 其它集成方（13）的菜单项：同样走描述符，命令回调在这里装配。
    // 外部 Agent 接入属于开发者选项，放在「工具 → 开发者 → AI 接入」子菜单里，
    // 避免把三个调试性质的操作直接摊在工具菜单顶层。
    const extras = options.extraTools?.() ?? [];
    if (extras.length) {
      const container = resolveDeveloperSubmenu(doc, binding);
      if (container) {
        for (const extra of extras) {
          const id = `${extra.id}-tools`;
          if (doc.getElementById(id)) continue;
          const menuitem = createMenuitem(doc, id, extra.label, extra.contributionId);
          const handler = (): void => {
            try {
              extra.onCommand(win);
            } catch (error) {
              options.logger.error('扩展菜单命令失败', {
                menu: extra.id,
                error: error instanceof Error ? error.message : String(error),
              });
              options.zotero.logError?.(error);
            }
          };
          menuitem.addEventListener?.('command', handler);
          container.appendChild(menuitem);
          binding.listeners.push({ element: menuitem, type: 'command', handler });
        }
      } else {
        options.logger.warn('未找到开发者子菜单，Agent 菜单项未注册');
      }
    }
  };

  /**
   * 取得「工具 → 开发者」下的弹层，并在其中建立 `AI 接入` 子菜单。
   * 返回可直接追加 menuitem 的容器；找不到开发者菜单时返回 null（不做顶层降级，
   * 否则调试类操作会挤在工具菜单里再次出现位置错误）。
   */
  const resolveDeveloperSubmenu = (
    doc: RuntimeXulDocument,
    binding: WindowBinding,
  ): RuntimeXulElement | null => {
    const existing = doc.getElementById(AGENT_SUBMENU_POPUP_ID);
    if (existing) return existing;
    const developerMenu = doc.getElementById(DEVELOPER_MENU_ID);
    if (!developerMenu) return null;
    const developerPopup =
      (developerMenu.querySelector?.('menupopup') as RuntimeXulElement | null) ??
      (developerMenu.firstElementChild as RuntimeXulElement | null);
    if (!developerPopup) return null;

    const create = (tag: string): RuntimeXulElement =>
      doc.createXULElement ? doc.createXULElement(tag) : doc.createElement(tag);

    const separator = createSeparator(doc, 'pe-agent-menu-sep');
    developerPopup.appendChild(separator);
    binding.nodes.push(separator);

    const submenu = create('menu');
    submenu.setAttribute('id', AGENT_SUBMENU_ID);
    submenu.setAttribute('label', AGENT_SUBMENU_LABEL);
    submenu.setAttribute('data-paper-enricher', 'agent');
    const submenuPopup = create('menupopup');
    submenuPopup.setAttribute('id', AGENT_SUBMENU_POPUP_ID);
    submenu.appendChild(submenuPopup);
    developerPopup.appendChild(submenu);
    binding.nodes.push(submenu);
    return submenuPopup;
  };

  const unregisterWindow = (win: RuntimeMainWindow): void => {
    const binding = bindings.get(win);
    if (!binding) return;
    for (const listener of binding.listeners) {
      listener.element.removeEventListener?.(listener.type, listener.handler);
    }
    for (const node of binding.nodes) {
      try {
        node.remove();
      } catch {
        node.parentNode?.removeChild(node);
      }
    }
    bindings.delete(win);
  };

  const registerAllWindows = (): void => {
    for (const win of options.zotero.getMainWindows?.() ?? []) registerWindow(win);
  };

  const unregisterAllWindows = (): void => {
    for (const win of [...bindings.keys()]) unregisterWindow(win);
  };

  return {
    registerWindow,
    unregisterWindow,
    registerAllWindows,
    unregisterAllWindows,
    /** 测试断言用：当前注册了菜单的窗口数。 */
    registeredWindowCount: (): number => bindings.size,
    menuItemIds: (win: RuntimeMainWindow): string[] =>
      (bindings.get(win)?.nodes ?? [])
        .map((node) => node.getAttribute('id') ?? node.id ?? '')
        .filter(Boolean),
    openWindow,
    windowKindFor: (id: string): UiWindowKind | null =>
      MENU_CONTRIBUTIONS.find((entry) => entry.id === id)?.window ?? null,
  };
}

export type UiBridge = ReturnType<typeof createUiBridge>;
