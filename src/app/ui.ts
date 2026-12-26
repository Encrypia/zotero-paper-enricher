import { recommendationSeeds } from './recommend-seeds.js';
import type { CollectionRef, ItemRef } from '../contracts/identity.js';
import type { AttachmentRef } from '../contracts/fulltext.js';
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
import { citationRecord } from '../contracts/storage.js';
import { collectLocalMaterials, toAiWindowItems, titlesOf } from './material.js';
import { keywordTagsOf } from '../contracts/abstract.js';
import { inspectLocalItem } from './local-item-facts.js';
import { isSupportedItemType, routeHintText } from './item-route.js';
import { articlePdf } from './adapters/primary-pdf.js';
import { cnSearchTargets } from './cn-library.js';
import type { PdfTextSource } from '../modules/abstract/index.js';

export const ITEM_MENU_ID = 'zotero-itemmenu';
export const COLLECTION_MENU_ID = 'zotero-collectionmenu';
export const TOOLS_MENU_ID = 'menu_ToolsPopup';
/** 工具菜单里的「开发者」子菜单（Zotero 自带）。 */
export const DEVELOPER_MENU_ID = 'developer-menu';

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
  verifyPdf?:(item:ItemRef,ctx:JobContext)=>Promise<{ok:boolean;message:string;hasPdf:boolean;pending?:boolean;createdItems?:ItemRef[]}>;
  createContext: (jobId: string, signal?:AbortSignal, onProgress?:(update:Partial<import('../contracts/jobs.js').JobProgress>)=>void) => JobContext;
  /** 每次注册窗口时求值，允许菜单项在启动后变化（13 的运行时在模块启动时创建）。 */
  extraTools?: () => readonly ExtraToolMenuItem[];
  /** 追加到窗口参数里的内容（例如 13 的设置区块描述符）。 */
  extraWindowArgs?: () => Record<string, unknown>;
  /** 把中文库检索地址包进学校代理；未配置代理时原样返回。 */
  cnSearchProxy?: (url: string) => string;
  /** 已核实的正文 PDF（多条 PDF 时页数按它统计）；未接线时退回最佳附件。 */
  preferredPdf?: (item: ItemRef) => Promise<AttachmentRef | null>;
  /** 插件自带的「查找全文」：处理条目 / 收藏夹 / 文库范围内的期刊条目，和原生查找全文分开。 */
  fulltextAction?: (items: ItemRef[], scope: { context: 'item' | 'collection' | 'library' }) => void;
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

  /**
   * 菜单项 + 图标。
   *
   * 新版 XUL 不再从 `image` 属性取图标（Zotero 自己也改用 `list-style-image`，
   * 例如 `.zotero-menuitem-relate-items`），所以这里同时给 class 与内联样式，
   * 只依赖 CSS 一条路径就能显示。
   */
  const createMenuitem = (doc: RuntimeXulDocument, id: string, label: string, contributionId: string): RuntimeXulElement => {
    const element = doc.createXULElement
      ? doc.createXULElement('menuitem')
      : doc.createElement('menuitem');
    element.setAttribute('id', id);
    element.setAttribute('label', label);
    element.setAttribute('data-paper-enricher', contributionId);
    element.setAttribute('class', 'menuitem-iconic');
    element.setAttribute('image', `${WINDOW_BASE}content/icons/pe-16.png`);
    element.setAttribute('style', `list-style-image:url("${WINDOW_BASE}content/icons/pe-16.png")`);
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

  /**
   * 收藏夹树里选中的文库（右键「我的文库」/群组文库根节点时使用）。
   *
   * 这类节点没有 collectionKey，`getSelectedCollection()` 返回 false，
   * 但 `getSelectedLibraryIDs()` 会给出文库 ID——右键整个文库要靠它。
   */
  const selectedLibraryId = (win: RuntimeMainWindow): number | null => {
    const ids = win.ZoteroPane?.getSelectedLibraryIDs?.() ?? [];
    const id = ids.find((value) => typeof value === 'number' && value > 0);
    if (typeof id === 'number') return id;
    const userLibraryID = options.zotero.Libraries?.userLibraryID;
    return typeof userLibraryID === 'number' ? userLibraryID : null;
  };

  const libraryLabel = (libraryID: number): string | null => {
    const libraries = options.zotero.Libraries;
    const found = libraries?.get?.(libraryID);
    const name = found ? (found.name ?? '').trim() : '';
    if (name) return name;
    return libraryID === libraries?.userLibraryID ? '我的文库' : null;
  };

  /** 整个文库的条目：顶层常规条目（不含附件/笔记子条目，不含已删除）。 */
  const libraryItems = async (libraryID: number): Promise<ItemRef[]> => {
    const itemsApi = options.zotero.Items;
    if (!itemsApi?.getAll) {
      options.logger.warn('Zotero.Items.getAll 不可用，无法枚举整个文库', { libraryID });
      return [];
    }
    const ids = await itemsApi.getAll(libraryID, true, false, true);
    const refs: ItemRef[] = [];
    // 批量取条目；逐条 getAsync 在整库范围要跑上千次，会拖慢所有文库菜单窗口。
    for (let offset = 0; offset < ids.length; offset += 200) {
      const ready = await itemsApi.getAsync(ids.slice(offset, offset + 200));
      for (const item of Array.isArray(ready) ? ready : [ready]) {
        if (!item || item.deleted) continue;
        if (!item.isRegularItem()) continue;
        refs.push({ libraryId: item.libraryID, itemKey: item.key });
      }
    }
    return refs;
  };

  /** 收藏夹显示名（界面文案用；取不到时退回 collectionKey）。 */
  const selectedCollectionName = (win: RuntimeMainWindow): string | null => {
    const raw = win.ZoteroPane?.getSelectedCollection?.(false) as { name?: string } | null | undefined;
    const name = raw?.name?.trim();
    return name ? name : null;
  };

  /**
   * 列表当前是否在显示子收藏夹里的条目。
   *
   * 就是条目列表工具栏上的「显示子收藏夹中的条目」开关，Zotero 存在 pref
   * `recursiveCollections`（`Zotero.Prefs` 会自动补 `extensions.zotero.` 前缀）。
   * 开着时收藏夹范围必须含子收藏夹，否则插件列出的条目数会比右侧列表少。
   */
  const includesSubcollectionItems = (): boolean => {
    try {
      const value = options.zotero.Prefs?.get('recursiveCollections');
      return value === true || value === 'true' || value === 1;
    } catch {
      return false;
    }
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

  /**
   * 本地条目事实：有多条 PDF 时优先用已核实的正文附件统计页数。
   * `pdfHealth` 会读文件头检查损坏，只在补全真正执行时开启，避免打开窗口就碰所有文件。
   */
  const inspectItem = async (ref: ItemRef, pdfHealth = false) => {
    const preferred = options.preferredPdf ? await options.preferredPdf(ref) : null;
    return inspectLocalItem(options.zotero, ref, { preferredPdf: preferred, pdfHealth });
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
    // 收藏夹右键但没选中具体收藏夹 = 右键了「我的文库」/群组文库根节点：按整个文库处理，
    // 不再报「未选择收藏夹」。
    const libraryID = requireScope && context === 'collection' && !collection ? selectedLibraryId(win) : null;
    const libraryMode = libraryID !== null;
    // 收藏夹范围跟随列表上的「显示子收藏夹中的条目」开关，条目数才和右侧列表一致。
    const includeSubcollections = Boolean(collection) && includesSubcollectionItems();
    const items = requireScope
      ? context === 'collection'
        ? collection
          ? await collectionItems(collection, includeSubcollections, ctx)
          : libraryID !== null
            ? await libraryItems(libraryID)
            : []
        : selectedItems(win)
      : [];

    if (requireScope && !items.length && !collection) {
      win.alert?.(
        libraryMode
          ? '这个文库中没有可处理的文献。'
          : '请先选择文献或收藏夹（也可以右键「我的文库」处理整个文库）。',
      );
      return;
    }

    // 引文网络按用户选择的范围扫描全部条目；显示时再从中挑最重要的 61 篇。
    const materialPool = items;
    // AI 总结先把窗口开出来，再在窗口里读取整个范围的本地状态；
    // 否则右键「我的文库」时会先扫描全部条目，用户长时间看不到窗口。
    const materials = contribution.window === 'ai'
      ? []
      : await collectLocalMaterials(materialPool, ctx, {
          services: options.services,
          pdfText: options.pdfText,
          includeFulltext: contribution.window !== 'scan' && contribution.window !== 'recommend',
          inspectItem: contribution.window === 'scan' || contribution.window === 'recommend'
            ? (ref) => inspectItem(ref) : undefined,
        });
    const preferences = await options.preferences.read();
    const titles = titlesOf(materials);
    const libraryName = libraryID !== null ? libraryLabel(libraryID) : null;
    /** 可写入的文库与收藏夹；列表读不到时至少给当前文库一项。 */
    const recommendLibraries = (): Array<{ libraryId: number; name: string }> => {
      const api = options.zotero.Libraries;
      const all = api?.getAll?.() ?? [];
      const entries = all.map(library => ({
        libraryId: library.libraryID,
        name: library.name?.trim() || (library.libraryID === api?.userLibraryID ? '我的文库' : `文库 ${library.libraryID}`),
      }));
      if (entries.length) return entries;
      const fallback = libraryID ?? api?.userLibraryID;
      return typeof fallback === 'number' ? [{ libraryId: fallback, name: '我的文库' }] : [];
    };
    /**
     * 全部收藏夹（含子收藏夹），带父收藏夹键：下拉要按树状结构折叠。
     */
    const recommendCollections = (): Array<{ libraryId: number; collectionKey: string; name: string; parentKey: string | null }> => {
      const collectionsApi = options.zotero.Collections;
      const ids = libraryID !== null ? [libraryID] : (options.zotero.Libraries?.getAll?.() ?? []).map(library => library.libraryID);
      const out: Array<{ libraryId: number; collectionKey: string; name: string; parentKey: string | null }> = [];
      for (const id of ids) {
        const all = collectionsApi?.getByLibrary?.(id, true, false) ?? [];
        const keyById = new Map<number, string>();
        for (const collection of all) keyById.set(collection.id, collection.key);
        for (const collection of all) {
          const parentId = collection.parentID;
          const parentKey = typeof parentId === 'number' ? keyById.get(parentId) ?? null : null;
          out.push({ libraryId: id, collectionKey: collection.key, name: collection.name, parentKey });
        }
      }
      return out;
    };
    /** 推荐窗口网络图：把一屏补满用的库内条目（只读标题/年份，不读正文）。 */
    const networkItems = async (): Promise<Array<{ libraryId: number; itemKey: string; title: string; year: number | null; citationCount: number | null; authors: string[]; journal: string | null; doi: string | null }>> => {
      try {
        const api = options.zotero.Items;
        if (!api?.getAll || !api.getAsync) return [];
        const wanted = new Set(items.map((ref) => `${ref.libraryId}/${ref.itemKey}`));
        const byLibrary = new Map<number, number[]>();
        for (const ref of items) byLibrary.set(ref.libraryId, []);
        for (const libraryId of byLibrary.keys()) byLibrary.set(libraryId, await api.getAll(libraryId, true, false, true));
        const out: Array<{ libraryId: number; itemKey: string; title: string; year: number | null; citationCount: number | null; authors: string[]; journal: string | null; doi: string | null }> = [];
        for (const ids of byLibrary.values()) {
          for (let offset = 0; offset < ids.length; offset += 200) {
            const got = await api.getAsync(ids.slice(offset, offset + 200));
            for (const item of Array.isArray(got) ? got : [got]) {
              if (!item || item.deleted) continue;
              if (!wanted.has(`${item.libraryID}/${item.key}`)) continue;
              const date = String(item.getField?.('date') ?? '');
              const matched = /(1[6-9]\d{2}|20\d{2}|2100)/.exec(date);
              // 与种子相同的对象结构：作者、期刊、DOI 都取，标签才能显示“作者 + 年份”。
              const creators = (item as { getCreators?(): Array<{ creatorType?: string; firstName?: string; lastName?: string; name?: string }> }).getCreators?.() ?? [];
              const authors = creators
                .filter((creator) => creator.creatorType === 'author' || !creator.creatorType)
                .map((creator) => creator.lastName?.trim() || creator.name?.trim() || creator.firstName?.trim() || '')
                .filter(Boolean);
              out.push({
                libraryId: item.libraryID,
                itemKey: item.key,
                title: String(item.getField?.('title') ?? ''),
                year: matched ? Number(matched[1]) : null,
                citationCount: null,
                authors,
                journal: String(item.getField?.('publicationTitle') ?? '') || null,
                doi: String(item.getField?.('DOI') ?? '') || null,
              });
            }
          }
        }
        // 补位条目也带“热度”：读本地缓存的被引数与年份，不联网；最多处理 250 条，避免开窗变慢。
        const pool = [...out].sort((a, b) => (b.year ?? -1) - (a.year ?? -1)).slice(0, 250);
        const heat = new Map<string, number | null>();
        for (const entry of pool) {
          try {
            const identity = await options.services.identity.resolve({ libraryId: entry.libraryId, itemKey: entry.itemKey }, ctx);
            if (identity.status !== 'success' || !identity.value) continue;
            const graph = await options.services.storage.readCitationGraph(identity.value, 'citations', ctx);
            if (graph.status === 'success' && graph.value) heat.set(`${entry.libraryId}/${entry.itemKey}`, citationRecord(graph.value).count);
          } catch {
            // 单条失败不影响其它补位条目。
          }
        }
        return out.map((entry) => ({ ...entry, citationCount: heat.get(`${entry.libraryId}/${entry.itemKey}`) ?? null }));
      } catch {
        return [];
      }
    };

    const args = {
      kind: contribution.window,
      services: options.services,
      preferences,
      preferenceStore: options.preferences,
      // 扫描窗口读 items/collection/mode；推荐窗口读 seeds/collection/batchSize。
      items,
      networkItems: contribution.window === 'recommend' ? await networkItems() : undefined,
      // 当前收藏夹（含子收藏夹）已收录的条目键：推荐状态要据此判“已在当前收藏夹”。
      collectionItemKeys: contribution.window === 'recommend' && collection
        ? items.map((ref) => `${ref.libraryId}/${ref.itemKey}`)
        : undefined,
      collection,
      collectionName: collection ? selectedCollectionName(win) : libraryName,
      mode: libraryMode
        ? 'library'
        : context === 'collection'
          ? (includeSubcollections ? 'collection_recursive' : 'collection')
          : 'selected_items',
      includeSubcollections,
      libraryId: libraryID,
      libraryName,
      batchSize: preferences.batchSize,
      seeds: contribution.window === 'recommend' ? await recommendationSeeds(materials, options.services, ctx) : items.map((item) => ({ item, label: titles[`${item.libraryId}/${item.itemKey}`] })),
      titles,
      // 补全窗口用它在打开时直接显示本地状态（不联网）。
      localFacts: Object.fromEntries(
        materials.map((entry) => [
          `${entry.item.libraryId}/${entry.item.itemKey}`,
          {
            hasFulltext: entry.hasFulltext ?? entry.material?.hasFulltext ?? false,
            unsupportedReason: entry.unsupportedReason,
            hasAbstract: entry.material?.hasAbstract ?? false,
            abstractChars: (entry.material?.abstractText ?? '').length,
            fulltextPages: entry.fulltextPages ?? entry.material?.pageCount ?? null,
            // 期刊名称（publicationTitle）：列里只显示与补全无关，补全流程不写这个字段。
            journalTitle: entry.journalTitle ?? entry.identity?.journal.title ?? null,
            // DOI 与题名：补全前识别示例/测试 DOI，避免对假条目发起外部请求。
            doi: entry.identity?.doi ?? null,
            title: entry.label ?? entry.identity?.title ?? null,
            route: entry.route ?? null,
            keywordTags: keywordTagsOf(entry.tags ?? []),
            routeHint: entry.route ? routeHintText(entry.route) : null,
            cnSearch: entry.route && entry.route !== 'international'
              ? cnSearchTargets({ title: entry.label, journalTitle: entry.journalTitle, university: entry.university, year: entry.identity?.year ?? null })
                .map(target => ({ ...target, url: options.cnSearchProxy?.(target.url) ?? target.url }))
              : [],
          },
        ]),
      ),
      createContext: options.createContext,
      verifyPdf:options.verifyPdf,
      openLocalPdf: async (ref: ItemRef): Promise<void> => {
        const parent = await options.zotero.Items?.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
        if (!parent) throw Error('条目已不可用');
        const preferred = await options.preferredPdf?.(ref);
        const pdf = await articlePdf(options.zotero, parent, preferred);
        if (!pdf) throw Error('这篇文献没有可打开的本地正文 PDF');
        const pane = options.zotero.getMainWindow?.()?.ZoteroPane as unknown as { viewAttachment?(ids: number[]): Promise<unknown> } | undefined;
        if (!pane?.viewAttachment) throw Error('Zotero PDF 阅读器不可用');
        await pane.viewAttachment([pdf.id]);
      },
      // 窗口脚本不能在主窗口之外直接调 Zotero，这里把「用系统浏览器打开链接」传进去。
      openExternal: (url: string): boolean => {
        try {
          options.zotero.launchURL?.(url);
          return Boolean(options.zotero.launchURL);
        } catch (error) {
          options.logger.warn('打开外部链接失败', {
            error: error instanceof Error ? error.message : String(error),
          });
          return false;
        }
      },
      aiItems: toAiWindowItems(materials),
      ...(contribution.window === 'ai' ? {
        loadAiItems: async () => {
          const loaderCtx = options.createContext('window-ai-items');
          const loaded = await collectLocalMaterials(items, loaderCtx, {
            services: options.services,
            pdfText: options.pdfText,
            includeFulltext: false,
            inspectItem: (ref) => inspectItem(ref),
          });
          return { items: toAiWindowItems(loaded), titles: titlesOf(loaded) };
        },
      } : {}),
      // 引文网络的「加入文献库」下拉：列出可写入的文库与全部收藏夹，默认停在当前收藏夹。
      libraries: contribution.window === 'recommend' ? recommendLibraries() : [],
      collections: contribution.window === 'recommend' ? recommendCollections() : [],
      currentLibraryId: libraryID,
      refreshLocalFacts: async (item:ItemRef)=>inspectItem(item, true),
      supportsItem: async (item: ItemRef) => isSupportedItemType((await inspectLocalItem(options.zotero, item)).itemType),
      loadAiMaterial: async (item: ItemRef, useFulltext: boolean, materialCtx: JobContext) => {
        let readFulltext=useFulltext;
        if(useFulltext&&options.verifyPdf){
          const verified=await options.verifyPdf(item,materialCtx);
          // 待人工确认时不报错、也不读未核对的 PDF：本次只用摘要，确认后下一次再读。
          if(verified.pending)readFulltext=false;
          else if(!verified.ok)throw Error(verified.message);
        }

        const loaded = await collectLocalMaterials([item], materialCtx, { services: options.services, pdfText: options.pdfText, includeFulltext: readFulltext, maxPages: null, inspectItem: (ref) => inspectItem(ref) });
        return loaded[0]?.material ?? null;
      },
      ...(options.extraWindowArgs?.() ?? {}),
    };

    const url = `${WINDOW_BASE}${descriptor.contentPath}`;
    const features = `chrome,centerscreen,resizable=yes,width=${descriptor.width},height=${descriptor.height}`;
    if (!win.openDialog) {
      options.logger.warn('窗口不支持 openDialog，无法打开界面', { kind: contribution.window });
      return;
    }
    const dialog = win.openDialog(url, descriptor.id, features, args) as
      | (RuntimeMainWindow & { focus?: () => void })
      | null;
    try {
      dialog?.focus?.();
    } catch {
      // 窗口已打开但未取得焦点时不影响功能，用户仍可在任务栏切换。
    }
  };

  /** 热更新后旧实例可能留下同名节点：先删再建，避免"菜单还在但点了没反应"。 */
  const removeStaleNode = (doc: RuntimeXulDocument, id: string): void => {
    const existing = doc.getElementById(id);
    if (!existing) return;
    try {
      existing.remove();
    } catch {
      existing.parentNode?.removeChild(existing);
    }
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
    removeStaleNode(doc, `pe-menu-sep-${context}`);
    const separator = createSeparator(doc, `pe-menu-sep-${context}`);
    popup.appendChild(separator);
    binding.nodes.push(separator);

    for (const contribution of contributions) {
      const id = `${contribution.id}-${context}`;
      removeStaleNode(doc, id);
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

  /**
   * 「工具 → 开发者」的弹层。Zotero 的 `#developer-menu` 里那个 `<menupopup>`
   * 没有 id，只能按结构取：优先 querySelector，退化为第一个子元素。
   */
  const resolveDeveloperPopup = (doc: RuntimeXulDocument): RuntimeXulElement | null => {
    const developerMenu = doc.getElementById(DEVELOPER_MENU_ID);
    if (!developerMenu) return null;
    return (
      (developerMenu.querySelector?.('menupopup') as RuntimeXulElement | null) ??
      developerMenu.firstElementChild ??
      null
    );
  };

  const registerWindow = (win: RuntimeMainWindow): void => {
    if (bindings.has(win)) return;
    const binding: WindowBinding = { window: win, nodes: [], listeners: [] };
    bindings.set(win, binding);
    const doc = win.document;
    registerForMenu(doc, ITEM_MENU_ID, 'item', menuItemsFor('item'), win, binding);
    registerForMenu(doc, COLLECTION_MENU_ID, 'collection', menuItemsFor('collection'), win, binding);
    // 插件自己的「查找全文」：条目菜单 + 收藏夹/文库右键菜单各一处，带插件图标。
    if (options.fulltextAction) {
      /** 条目列表里选中的期刊条目（收藏夹/文库右键不依赖它）。 */
      const selectedJournalRefs = (win: RuntimeMainWindow): ItemRef[] => {
        const selected = win.ZoteroPane?.getSelectedItems?.() ?? [];
        return selected
          .filter((item) => item && !item.deleted && item.itemType === 'journalArticle' && item.isRegularItem())
          .map((item) => ({ libraryId: item.libraryID, itemKey: item.key }));
      };

      const registerEntry = (
        popupId: string,
        id: string,
        resolve: (win: RuntimeMainWindow) => Promise<ItemRef[]>,
        scope: 'item' | 'collection' | 'library',
      ): { element: RuntimeXulElement; updateVisibility: () => void } | null => {
        const popup = doc.getElementById(popupId);
        if (!popup) return null;
        removeStaleNode(doc, id);
        const menuitem = createMenuitem(doc, id, '查找全文', 'pe-fulltext');
        const handler = (): void => {
          void (async () => {
            try {
              const items = await resolve(win);
              if (!items.length) return;
              options.fulltextAction?.(items, { context: scope });
            } catch (error) {
              options.logger.error('查找全文失败', { error: error instanceof Error ? error.message : String(error) });
              options.zotero.logError?.(error);
            }
          })();
        };
        menuitem.addEventListener?.('command', handler);
        popup.appendChild(menuitem);
        binding.nodes.push(menuitem);
        binding.listeners.push({ element: menuitem, type: 'command', handler });
        return {
          element: menuitem,
          updateVisibility: (): void => {
            const selected = win.ZoteroPane?.getSelectedItems?.() ?? [];
            const hasJournal = selected.some(
              (item) => item && !item.deleted && item.itemType === 'journalArticle' && item.isRegularItem(),
            );
            if (hasJournal) menuitem.removeAttribute('hidden');
            else menuitem.setAttribute('hidden', 'true');
          },
        };
      };

      // 条目菜单：只处理选中的期刊条目。
      const itemEntry = registerEntry(
        ITEM_MENU_ID,
        'pe-fulltext-menu-item',
        async (win) => selectedJournalRefs(win),
        'item',
      );
      if (itemEntry) {
        const popup = doc.getElementById(ITEM_MENU_ID);
        const updateVisibility = (): void => itemEntry.updateVisibility();
        popup?.addEventListener?.('popupshowing', updateVisibility);
        if (popup) binding.listeners.push({ element: popup, type: 'popupshowing', handler: updateVisibility });
        updateVisibility();
      }

      // 收藏夹 / 文库右键菜单：收藏夹 → 该收藏夹条目；文库根节点 → 整个文库的条目。
      const collectionEntry = registerEntry(
        COLLECTION_MENU_ID,
        'pe-fulltext-menu-collection',
        async (win) => {
          const collection = selectedCollection(win);
          if (collection) {
            const ctx = options.createContext(`paper-enricher-fulltext-collection-${Date.now()}`);
            return collectionItems(collection, includesSubcollectionItems(), ctx);
          }
          const libraryID = selectedLibraryId(win);
          if (libraryID === null) return [];
          return libraryItems(libraryID);
        },
        'collection',
      );
      if (collectionEntry) {
        // 收藏夹菜单只在左栏右键时出现，始终显示。
        collectionEntry.element.removeAttribute('hidden');
      }
    }

    for (const contribution of toolsContributions) {
      const popup = doc.getElementById(TOOLS_MENU_ID);
      if (!popup) continue;
      const id = `${contribution.id}-tools`;
      removeStaleNode(doc, id);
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

    // 其它集成方（13）的菜单项：按用户要求放在「工具 → 开发者 → AI 接入」。
    const extras = options.extraTools?.() ?? [];
    if (extras.length) {
      // 清掉旧版本可能留下的嵌套子菜单，避免升级后出现重复或点不动的节点。
      removeStaleNode(doc, 'paper-enricher-agent-menu');
      removeStaleNode(doc, 'paper-enricher-agent-menu-popup');
      removeStaleNode(doc, 'pe-agent-menu-sep');
      const developerPopup = resolveDeveloperPopup(doc);
      if (!developerPopup) {
        options.logger.warn('未找到「工具 → 开发者」子菜单，Agent 菜单项未注册');
      } else {
        for (const extra of extras) {
          const id = `${extra.id}-tools`;
          removeStaleNode(doc, id);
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
          developerPopup.appendChild(menuitem);
          binding.nodes.push(menuitem);
          binding.listeners.push({ element: menuitem, type: 'command', handler });
        }
      }
    }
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
