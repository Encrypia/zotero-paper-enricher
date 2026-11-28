/**
 * Zotero 运行时最小接口。
 *
 * 只声明本插件实际调用的成员，依据 `types/zotero.d.ts` 与 Zotero 10.0.6
 * `omni.ja` 源码只读核对（见 `src/app/HANDOFF.md` 的核对清单）。
 * 适配器全部显式接收本接口，测试用 fake 实现，Node 环境下不引用全局对象。
 */

export interface RuntimeCreator {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  creatorType?: string | null;
  fieldMode?: number | null;
}

export interface RuntimeItem {
  id: number;
  key: string;
  libraryID: number;
  itemType: string;
  deleted: boolean;
  parentItemID?: number | null;
  attachmentContentType?: string | null;
  isRegularItem(): boolean;
  isAttachment(): boolean;
  /** 已核对：`Zotero.Item.prototype.isPDFAttachment()`。 */
  isPDFAttachment?(): boolean;
  getField(field: string): string;
  setField(field: string, value: string | null): void;
  saveTx(options?: Record<string, unknown>): Promise<number>;
  getAttachments(): number[];
  fileExists(): Promise<boolean>;
  getTags(): Array<{ tag: string }>;
  addTag(tag: string): boolean;
  removeTag(tag: string): void;
  /** 笔记专用：`Zotero.Item.prototype.getNote/setNote/isNote`，只在 itemType 为 note 时有效。 */
  getNote?(): string;
  setNote?(html: string): void;
  isNote?(): boolean;
  /** 子笔记 id 列表；`Zotero.Item.prototype.getNotes()`。 */
  getNotes?(): number[];
  getCollections(): number[];
  /** 已核对：`Zotero.Item.prototype.addToCollection(collectionID)`。 */
  addToCollection?(collectionID: number): void;
  removeFromCollection?(collectionID: number): void;
  /** 已核对：`Zotero.Item.prototype.getCreators()`。 */
  getCreators?(): RuntimeCreator[];
  setCreators?(creators: RuntimeCreator[]): void;
  getDisplayTitle?(): string;
  /** 已核对：`Zotero.Item.prototype.getFilePath()`；附件本地路径，没有文件时返回 false。 */
  getFilePath?(): string | false;
}

export interface RuntimeCollection {
  id: number;
  key: string;
  libraryID: number;
  name: string;
  /** ???????? false????????????????? */
  parentID?: number | false;
  /** 已核对：`getChildItems(asIDs, includeTrashed)`；第二参数是“含回收站”，不是子收藏夹。 */
  getChildItems(asIDs?: boolean, includeTrashed?: boolean): Promise<number[]>;
  /** 已核对：`getChildCollections(asIDs, includeTrashed)`。 */
  getChildCollections?(asIDs?: boolean, includeTrashed?: boolean): number[] | RuntimeCollection[];
  /** 已核对：`loadDataType('childItems' | 'childCollections')`；未加载时 getChild* 会抛错。 */
  loadDataType?(type: string): Promise<void>;
  /**
   * 已核对：Zotero 10 的 `getDescendents(asIDs, type, includeTrashed)` 返回的是
   * `{ id, key, name, type, level, parent }` 描述对象，不是 Collection 实例；
   * 调用方必须按 id/key 重新解析成 Collection 才能读取条目。
   */
  getDescendents?(asIDs?: boolean, type?: string): Array<RuntimeCollection | number | { id: number; key?: string }>;
}

export interface RuntimeLibrary {
  libraryID: number;
  editable: boolean;
  filesEditable?: boolean;
  name?: string;
}

export interface RuntimeHttpResponse {
  status: number;
  responseText?: string;
  /** `responseType: 'arraybuffer'` 时的原始字节缓冲。 */
  response?: unknown;
  responseURL?: string;
  getResponseHeader?(name: string): string | null;
}

export interface RuntimePrefs {
  get(pref: string): unknown;
  set(pref: string, value: unknown): void;
}

export interface RuntimeItemsApi {
  get(id: number): RuntimeItem | false;
  getAsync(ids: number | number[]): Promise<RuntimeItem | RuntimeItem[]>;
  getByLibraryAndKeyAsync(libraryID: number, key: string): Promise<RuntimeItem | false>;
  /** 已核对：`Zotero.Items.prototype.getAll(libraryID, onlyTopLevel, includeDeleted, asIDs)`。 */
  getAll?(libraryID: number, onlyTopLevel?: boolean, includeDeleted?: boolean, asIDs?: boolean): Promise<number[]>;
  trashTx?(ids: number | number[]): Promise<unknown>;
}

export interface RuntimeCollectionsApi {
  get(id: number): RuntimeCollection | false;
  getByLibraryAndKeyAsync(libraryID: number, key: string): Promise<RuntimeCollection | false>;
  /** 已核对：`Zotero.Collections.prototype.getByLibrary(libraryID, recursive, includeTrashed)`。 */
  getByLibrary?(libraryID: number, recursive?: boolean, includeTrashed?: boolean): RuntimeCollection[];
}

export interface RuntimeSearchApi {
  libraryID: number;
  addCondition(condition: string, operator: string, value: string): void;
  search(): Promise<number[]>;
}

export interface RuntimeFileApi {
  putContentsAsync?(path: string, contents: string): Promise<void>;
  getContentsAsync?(path: string): Promise<string>;
  /** 同步读取（`chrome://` 资源）；内置 Top 名单用它读。 */
  getContentsFromURL?(url: string): string;
  createDirectoryIfMissingAsync?(path: string): Promise<void>;
  /** 已核对：`Zotero.File.pathToFile()`（返回 nsIFile）。 */
  pathToFile?(path: string): unknown;
}

export interface RuntimePdfWorkerApi {
  getFullText(
    itemID: number,
    maxPages?: number | null,
    isPriority?: boolean,
    password?: string | null,
  ): Promise<{ text?: string; extractedPages?: number; totalPages?: number }>;
}

export interface RuntimeAttachmentsApi {
  getFileResolvers(item: RuntimeItem, methods?: string[], automatic?: boolean): Promise<unknown[]>;
  addFileFromURLs(
    item: RuntimeItem,
    urlResolvers: unknown[],
    options?: Record<string, unknown>,
  ): Promise<RuntimeItem | null>;
}

/**
 * 条目列表视图（`ZoteroPane.itemsView`）。
 *
 * 只声明"轻量重画"用到的两个成员：清行缓存 + 重画可见行。用它代替
 * `ItemTreeManager.refreshColumns()` 可以避免重新载入列表（那会把滚动位置拉回选中项）。
 */
export interface RuntimeItemTreeView {
  /** 清行缓存：`ids` 为条目 ID 数组，`true` 表示全部。 */
  invalidateRowCache?(ids: number[] | true): void;
  /** 只重画可见行；不改选中，也不改滚动位置。 */
  tree?: { invalidate?(): void };
}

export interface RuntimeZoteroPane {
  getSelectedItems?(): RuntimeItem[];
  getSelectedCollection?(asID?: boolean): RuntimeCollection | number | false | null;
  /** 已核对：`ZoteroPane.prototype.getSelectedLibraryIDs()`，返回 0/1 个文库 ID。 */
  getSelectedLibraryIDs?(): number[];
  selectItem?(itemID: number): Promise<unknown>;
  itemsView?: RuntimeItemTreeView;
}

export interface RuntimeXulDocument {
  getElementById(id: string): RuntimeXulElement | null;
  createElement(tag: string): RuntimeXulElement;
  createXULElement?(tag: string): RuntimeXulElement;
  addEventListener?(type: string, listener: (event: unknown) => void, useCapture?: boolean): void;
  removeEventListener?(type: string, listener: (event: unknown) => void, useCapture?: boolean): void;
  querySelector?(selectors: string): RuntimeXulElement | null;
  querySelectorAll?(selectors: string): RuntimeXulElement[];
}

export interface RuntimeXulElement {
  id?: string;
  label?: string;
  hidden?: boolean;
  disabled?: boolean;
  value?: string;
  parentNode?: {
    removeChild(child: RuntimeXulElement): void;
    insertBefore?(child: RuntimeXulElement, reference: RuntimeXulElement | null): RuntimeXulElement;
  } | null;
  appendChild(child: RuntimeXulElement): RuntimeXulElement;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  remove(): void;
  addEventListener?(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
  addmenuitemsep?(label: string): RuntimeXulElement;
  /** 查找子节点；用于定位「工具 → 开发者」菜单里没有 id 的匿名 menupopup。 */
  querySelector?(selectors: string): RuntimeXulElement | null;
  querySelectorAll?(selectors: string): RuntimeXulElement[];
  firstElementChild?: RuntimeXulElement | null;
}

export interface RuntimeMainWindow {
  document: RuntimeXulDocument;
  ZoteroPane?: RuntimeZoteroPane;
  openDialog?(url: string, name: string, features: string, args?: unknown): RuntimeMainWindow | null;
  alert?(message: string): void;
  /** XUL 窗口的 prompt 对话框；用于生成配对码/选择客户端等一次性输入。 */
  prompt?(message: string, initial?: string): string | null;
  arguments?: unknown[];
}

export interface RuntimeZotero {
  /** 运行中的 Zotero 版本，例如 `10.0.6`；用于版本门槛诊断。 */
  version?: string;
  debug?(message: string, level?: number): void;
  logError?(error: unknown): void;
  getMainWindows?(): RuntimeMainWindow[];
  getMainWindow?(): RuntimeMainWindow | null;
  initializationPromise?: Promise<void>;
  /** 首选项面板注册（Zotero 7+）；缺失时跳过并记录。 */
  PreferencePanes?: {
    register(options: Record<string, unknown>): Promise<string>;
  };
  /** 条目列表自定义列（Zotero 7+）；缺失时跳过并记录。 */
  ItemTreeManager?: {
    registerColumn?(option: Record<string, unknown>): string;
    unregisterColumn?(dataKey: string): boolean;
    refreshColumns?(): void;
  };
  Items?: RuntimeItemsApi;
  /** 条目构造器：`new Zotero.Item(itemType)`。 */
  Item?: new (itemType: string) => RuntimeItem;
  Libraries?: {
    userLibraryID: number;
    get(id: number): RuntimeLibrary | false;
    getAll(): RuntimeLibrary[];
  };
  Collections?: RuntimeCollectionsApi;
  Search?: new () => RuntimeSearchApi;
  HTTP?: {
    request(method: string, url: string, options?: Record<string, unknown>): Promise<RuntimeHttpResponse>;
  };
  Prefs?: RuntimePrefs;
  File?: RuntimeFileApi;
  DataDirectory?: { dir: string };
  PDFWorker?: RuntimePdfWorkerApi;
  Fulltext?: { getPages(itemID: number): Promise<{ total?: number; indexedPages?: number } | false | null> };
  Attachments?: RuntimeAttachmentsApi;
  Promise?: { delay(ms: number): Promise<void> };
  /** 已核对：`Zotero.launchURL(url)` 用系统浏览器打开链接。 */
  launchURL?(url: string): void;
}

/** 只读 Gecko 服务子集；仅用于系统凭据库探测。 */
export interface RuntimeServices {
  logins?: {
    findLogins(options: Record<string, unknown>): unknown[];
    searchLogins(options: Record<string, unknown>): unknown[];
    addLogin(login: Record<string, unknown>): void;
    removeLogin(login: unknown): void;
  };
  prefs?: { get(pref: string, defaultValue?: unknown): unknown; set(pref: string, value: unknown): void };
  scriptloader?: { loadSubScript(url: string, scope?: unknown): void };
}

export interface RuntimeScope {
  zotero: RuntimeZotero;
  services?: RuntimeServices;
}

const ZOTERO_MAJOR_MINIMUM = 10;

/** 启动前核对必需能力；缺失即抛出可读错误，避免半初始化崩溃。 */
export function assertRuntimeCapabilities(zotero: RuntimeZotero): void {
  const missing: string[] = [];
  const required: Array<[keyof RuntimeZotero, string]> = [
    ['Items', 'Zotero.Items'],
    ['Libraries', 'Zotero.Libraries'],
    ['Collections', 'Zotero.Collections'],
    ['Prefs', 'Zotero.Prefs'],
    ['HTTP', 'Zotero.HTTP'],
  ];
  for (const [key, label] of required) {
    if (zotero[key] === undefined || zotero[key] === null) missing.push(label);
  }
  if (!zotero.Item) missing.push('Zotero.Item');
  if (!zotero.getMainWindows) missing.push('Zotero.getMainWindows');
  if (missing.length) throw new Error(`Zotero 运行时缺少必需 API：${missing.join('、')}`);
}

/** 判断 Zotero 主版本是否满足最低要求。 */
export function isSupportedZoteroVersion(version: string | null): boolean {
  if (!version) return false;
  const major = Number.parseInt(version.split('.')[0] ?? '', 10);
  return Number.isFinite(major) ? major >= ZOTERO_MAJOR_MINIMUM : false;
}
