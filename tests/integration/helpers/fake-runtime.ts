/**
 * 集成测试用的 fake Zotero 运行时。
 *
 * 只实现 `src/app/runtime.ts` 声明的成员，不模拟真实 Zotero 的全部行为；
 * 目的是让装配、生命周期、菜单与端到端场景在 Node 里可验证，
 * 且**绝不**接触真实 Zotero 或真实文库。
 */
import type { HttpClient, HttpRequestOptions } from '../../../src/contracts/http.js';
import type {
  RuntimeAttachmentsApi,
  RuntimeCollection,
  RuntimeCollectionsApi,
  RuntimeCreator,
  RuntimeHttpResponse,
  RuntimeItem,
  RuntimeItemsApi,
  RuntimeMainWindow,
  RuntimePdfWorkerApi,
  RuntimeSearchApi,
  RuntimeXulDocument,
  RuntimeXulElement,
  RuntimeZotero,
} from '../../../src/app/runtime.js';

export interface FakeItemInit {
  libraryId?: number;
  key: string;
  itemType?: string;
  fields?: Record<string, string>;
  creators?: RuntimeCreator[];
  tags?: string[];
  collections?: string[];
  attachments?: Array<{ key: string; contentType: string; fileExists: boolean }>;
}

export interface FakeCollectionInit {
  libraryId?: number;
  key: string;
  name: string;
  parentKey?: string | null;
  itemKeys?: string[];
}

export interface FakeHttpCall {
  method: string;
  url: string;
  options: Record<string, unknown> | undefined;
  responseType: unknown;
}

export interface FakeHttpResponse {
  status: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
  responseURL?: string;
  bytes?: Uint8Array;
}

export type FakeHttpHandler = (
  method: string,
  url: string,
  options: Record<string, unknown> | undefined,
) => FakeHttpResponse | undefined | Promise<FakeHttpResponse | undefined>;

export interface FakeZoteroOptions {
  libraries?: Array<{ libraryID: number; editable?: boolean; name?: string }>;
  items?: FakeItemInit[];
  collections?: FakeCollectionInit[];
  /** 完整 prefs 名（含 `extensions.zotero.`）。 */
  prefs?: Record<string, unknown>;
  http?: FakeHttpHandler;
  /** 附件 itemKey → PDF 文本；缺省表示没有文本层（模拟扫描件）。 */
  pdfText?: Record<string, string>;
  /** DOI 翻译器返回的书目记录（供"按 DOI 建条目"的离线验证）。 */
  translateRecords?: Array<Record<string, unknown>>;
  dataDirectory?: string;
}

export class FakeElement implements RuntimeXulElement {
  id = '';
  label = '';
  hidden = false;
  disabled = false;
  value = '';
  parentNode: { removeChild(child: RuntimeXulElement): void } | null = null;
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(readonly tag: string) {}

  appendChild(child: RuntimeXulElement): RuntimeXulElement {
    const element = child as FakeElement;
    element.parentNode = { removeChild: (target) => this.removeChild(target as FakeElement) };
    this.children.push(element);
    return element;
  }

  removeChild(child: FakeElement): void {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'label') this.label = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  /** 测试辅助：触发事件（command / popupshowing …）。 */
  dispatch(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type });
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  querySelector(selectors: string): FakeElement | null {
    const tag = selectors.trim();
    for (const child of this.children) {
      if (child.tag === tag) return child;
      const nested = child.querySelector(tag);
      if (nested) return nested;
    }
    return null;
  }

  descendantElements(): FakeElement[] {
    const result: FakeElement[] = [];
    for (const child of this.children) result.push(child, ...child.descendantElements());
    return result;
  }
}

export class FakeDocument implements RuntimeXulDocument {
  readonly root = new FakeElement('window');

  getElementById(id: string): FakeElement | null {
    for (const element of this.root.descendantElements()) {
      if (element.id === id) return element;
    }
    return null;
  }

  createElement(tag: string): RuntimeXulElement {
    return new FakeElement(tag);
  }

  createXULElement(tag: string): RuntimeXulElement {
    return new FakeElement(tag);
  }

  addPopup(id: string): FakeElement {
    const popup = new FakeElement('menupopup');
    popup.setAttribute('id', id);
    this.root.appendChild(popup);
    return popup;
  }
}

export interface FakeWindowOptions {
  selectedItems?: FakeItem[];
  selectedCollection?: FakeCollection | null;
}

export class FakeWindow implements RuntimeMainWindow {
  readonly document = new FakeDocument();
  readonly openDialogs: Array<{ url: string; name: string; features: string; args: unknown }> = [];
  readonly alerts: string[] = [];
  focusCalls = 0;
  arguments?: unknown[];
  readonly ZoteroPane: {
    getSelectedItems(): FakeItem[];
    getSelectedCollection(): FakeCollection | null;
    getSelectedLibraryIDs(): number[];
  };
  private selectedItems: FakeItem[];
  private selectedCollection: FakeCollection | null;
  /** 选中的文库 ID：右键文库根节点（没有具体收藏夹）时用它枚举整个文库。 */
  selectedLibraryID = 1;

  constructor(state: FakeWindowOptions = {}) {
    this.document.addPopup('zotero-itemmenu');
    this.document.addPopup('zotero-collectionmenu');
    this.document.addPopup('menu_ToolsPopup');
    // 工具 → 开发者：Zotero 自带的子菜单，其 menupopup 没有 id。
    const developerMenu = new FakeElement('menu');
    developerMenu.setAttribute('id', 'developer-menu');
    developerMenu.setAttribute('label', '开发者');
    developerMenu.appendChild(new FakeElement('menupopup'));
    this.document.root.appendChild(developerMenu);
    this.selectedItems = state.selectedItems ?? [];
    this.selectedCollection = state.selectedCollection ?? null;
    this.ZoteroPane = {
      getSelectedItems: () => this.selectedItems,
      getSelectedCollection: () => this.selectedCollection,
      // 真实 Zotero 的 getSelectedLibraryIDs()：没选具体收藏夹（右键「我的文库」）时给文库 ID。
      getSelectedLibraryIDs: () => [this.selectedCollection?.libraryID ?? this.selectedLibraryID],
    };
  }

  setSelection(items: FakeItem[], collection: FakeCollection | null = null): void {
    this.selectedItems = items;
    this.selectedCollection = collection;
  }

  openDialog(url: string, name: string, features: string, args?: unknown): FakeWindow {
    this.openDialogs.push({ url, name, features, args });
    return this;
  }

  focus(): void {
    this.focusCalls += 1;
  }

  alert(message: string): void {
    this.alerts.push(message);
  }

  popupChildren(popupId: string): FakeElement[] {
    return [...(this.document.getElementById(popupId)?.children ?? [])];
  }
}

export class FakeLibrary {
  constructor(
    readonly libraryID: number,
    readonly editable: boolean,
    readonly name: string,
  ) {}
}

export class FakeItem implements RuntimeItem {
  deleted = false;
  parentItemID: number | null = null;
  attachmentContentType: string | null = null;
  readonly fields = new Map<string, string>();
  creators: RuntimeCreator[] = [];
  readonly tags = new Set<string>();
  readonly relations: Record<string, string[]> = {};
  readonly collectionIds = new Set<number>();
  readonly attachmentIds: number[] = [];
  /** 附件是否有本地文件（由 init.attachments[].fileExists 决定）。 */
  hasLocalFile = false;
  saveCount = 0;
  /** 模拟 Zotero 维护的版本戳：每次 saveTx 都会变，笔记增量扫描靠它判断。 */
  dateModified = 'v0';
  version = 0;

  constructor(
    readonly id: number,
    readonly key: string,
    public libraryID: number,
    readonly itemType: string,
    private readonly library: () => FakeLibrary,
  ) {}

  isRegularItem(): boolean {
    return this.itemType !== 'attachment' && this.itemType !== 'note';
  }

  isAttachment(): boolean {
    return this.itemType === 'attachment';
  }

  isPDFAttachment(): boolean {
    return this.isAttachment() && this.attachmentContentType === 'application/pdf';
  }

  getField(field: string): string {
    return this.fields.get(field) ?? '';
  }

  setField(field: string, value: string | null): void {
    if (!this.library().editable) throw new Error('文库只读，拒绝写入');
    this.fields.set(field, value ?? '');
  }

  /** 由 fake 注入：保存后注册到文库并把笔记挂到父条目下（模拟 Zotero 行为）。 */
  static afterSave: ((item: FakeItem) => void) | null = null;

  async saveTx(): Promise<number> {
    this.saveCount += 1;
    this.version += 1;
    this.dateModified = `v${this.version}`;
    if (!this.library().editable) throw new Error('文库只读，拒绝写入');
    FakeItem.afterSave?.(this);
    return this.id;
  }

  getAttachments(): number[] {
    return [...this.attachmentIds];
  }

  /** 子笔记的 item id；与 Zotero 一样由 saveTx 建立父子关系。 */
  readonly noteIds: number[] = [];
  noteHtml = '';

  isNote(): boolean {
    return this.itemType === 'note';
  }

  getNote(): string {
    return this.noteHtml;
  }

  setNote(html: string): void {
    if (!this.library().editable) throw new Error('文库只读，拒绝写入');
    this.noteHtml = html;
  }

  getNotes(): number[] {
    return [...this.noteIds];
  }

  async fileExists(): Promise<boolean> {
    return this.hasLocalFile;
  }

  getRelations(): Record<string, string[]> {
    return this.relations;
  }

  addRelation(predicate: string, object: string): void {
    (this.relations[predicate] ??= []).push(object);
  }

  getTags(): Array<{ tag: string }> {
    return [...this.tags].map((tag) => ({ tag }));
  }

  addTag(tag: string): boolean {
    if (this.tags.has(tag)) return false;
    this.tags.add(tag);
    return true;
  }

  removeTag(tag: string): void {
    this.tags.delete(tag);
  }

  getCollections(): number[] {
    return [...this.collectionIds];
  }

  addToCollection(collectionID: number): void {
    this.collectionIds.add(collectionID);
  }

  removeFromCollection(collectionID: number): void {
    this.collectionIds.delete(collectionID);
  }

  getCreators(): RuntimeCreator[] {
    return this.creators;
  }

  setCreators(creators: RuntimeCreator[]): void {
    this.creators = creators;
  }

  getDisplayTitle(): string {
    return this.getField('title');
  }
}

export class FakeCollection implements RuntimeCollection {
  private readonly items: FakeItem[];
  private readonly all: FakeCollection[];

  constructor(
    readonly id: number,
    readonly key: string,
    readonly libraryID: number,
    readonly name: string,
    items: FakeItem[],
    all: FakeCollection[],
    private readonly parentKey: string | null,
  ) {
    this.items = items;
    this.all = all;
  }

  async getChildItems(): Promise<number[]> {
    return this.items.map((item) => item.id);
  }

  getChildCollections(): FakeCollection[] {
    return this.all.filter((collection) => collection.parentKey === this.key);
  }
}

export interface FakeZotero extends RuntimeZotero {
  readonly items: FakeItem[];
  readonly collections: FakeCollection[];
  readonly libraries: FakeLibrary[];
  readonly httpCalls: FakeHttpCall[];
  readonly savedPrefs: Map<string, unknown>;
  readonly files: Map<string, string>;
  readonly windows: FakeWindow[];
  /** 记录 PreferencePanes.register 的调用，用于断言首选项面板注册。 */
  readonly registeredPanes: Array<Record<string, unknown>>;
  addItem(init: FakeItemInit): FakeItem;
  findItem(key: string): FakeItem | undefined;
}

/** 构造 fake Zotero。 */
export function createFakeZotero(options: FakeZoteroOptions = {}): FakeZotero {
  const libraries = (options.libraries ?? [{ libraryID: 1, editable: true }]).map(
    (entry) => new FakeLibrary(entry.libraryID, entry.editable !== false, entry.name ?? `Library ${entry.libraryID}`),
  );
  const items: FakeItem[] = [];
  const collections: FakeCollection[] = [];
  const httpCalls: FakeHttpCall[] = [];
  const savedPrefs = new Map<string, unknown>(Object.entries(options.prefs ?? {}));
  const files = new Map<string, string>();
  const windows: FakeWindow[] = [];
  const registeredPanes: Array<Record<string, unknown>> = [];
  let nextId = 1;

  const libraryOf = (libraryId: number): FakeLibrary =>
    libraries.find((entry) => entry.libraryID === libraryId) ?? (libraries[0] as FakeLibrary);

  const newItem = (key: string, libraryId: number, itemType: string): FakeItem =>
    new FakeItem(nextId++, key, libraryId, itemType, () => libraryOf(libraryId));

  const createItem = (init: FakeItemInit): FakeItem => {
    const libraryId = init.libraryId ?? 1;
    const item = newItem(init.key, libraryId, init.itemType ?? 'journalArticle');
    for (const [field, value] of Object.entries(init.fields ?? {})) item.fields.set(field, value);
    item.creators = [...(init.creators ?? [])];
    for (const tag of init.tags ?? []) item.tags.add(tag);
    items.push(item);
    for (const attachment of init.attachments ?? []) {
      const attachmentItem = newItem(attachment.key, libraryId, 'attachment');
      attachmentItem.attachmentContentType = attachment.contentType;
      attachmentItem.hasLocalFile = attachment.fileExists;
      attachmentItem.parentItemID = item.id;
      items.push(attachmentItem);
      item.attachmentIds.push(attachmentItem.id);
    }
    return item;
  };

  for (const init of options.items ?? []) createItem(init);

  for (const init of options.collections ?? []) {
    const libraryId = init.libraryId ?? 1;
    const members = items.filter(
      (item) => item.libraryID === libraryId && (init.itemKeys ?? []).includes(item.key),
    );
    const collection = new FakeCollection(nextId++, init.key, libraryId, init.name, members, collections, init.parentKey ?? null);
    collections.push(collection);
    for (const member of members) member.collectionIds.add(collection.id);
  }

  const itemsApi: RuntimeItemsApi = {
    get(id) {
      return items.find((item) => item.id === id) ?? false;
    },
    async getAsync(ids) {
      if (Array.isArray(ids)) {
        return ids
          .map((id) => items.find((item) => item.id === id))
          .filter((item): item is FakeItem => Boolean(item));
      }
      return (items.find((item) => item.id === ids) ?? false) as unknown as RuntimeItem;
    },
    async getByLibraryAndKeyAsync(libraryID, key) {
      return items.find((item) => item.libraryID === libraryID && item.key === key) ?? false;
    },
    async trashTx(ids) {
      const list = Array.isArray(ids) ? ids : [ids];
      for (const id of list) {
        const target = items.find(item => item.id === id);
        if (!target) continue;
        target.deleted = true;
        if (target.parentItemID) {
          const parent = items.find(item => item.id === target.parentItemID);
          const position = parent?.noteIds.indexOf(target.id) ?? -1;
          if (parent && position >= 0) parent.noteIds.splice(position, 1);
        }
      }
      return list.length;
    },
    async getAll(libraryID, onlyTopLevel = true, includeDeleted = false) {
      return items
        .filter((item) => item.libraryID === libraryID
          && (includeDeleted || !item.deleted)
          && (onlyTopLevel ? item.isRegularItem() : item.isRegularItem() || item.itemType === 'note'))
        .map((item) => item.id);
    },
  };

  // saveTx 后才进文库（`new Zotero.Item()` 本身不入库），笔记还要挂到父条目下。
  FakeItem.afterSave = saved => {
    if (!items.includes(saved)) items.push(saved);
    if (!saved.parentItemID) return;
    const parent = items.find(item => item.id === saved.parentItemID);
    if (parent && !parent.noteIds.includes(saved.id)) parent.noteIds.push(saved.id);
  };

  const collectionsApi: RuntimeCollectionsApi = {
    get(id) {
      return collections.find((collection) => collection.id === id) ?? false;
    },
    async getByLibraryAndKeyAsync(libraryID, key) {
      return collections.find((collection) => collection.libraryID === libraryID && collection.key === key) ?? false;
    },
    getByLibrary(libraryID) {
      return collections.filter((collection) => collection.libraryID === libraryID);
    },
  };

  const http: NonNullable<RuntimeZotero['HTTP']> = {
    async request(method, url, requestOptions) {
      httpCalls.push({ method, url, options: requestOptions, responseType: requestOptions?.responseType });
      const response = await options.http?.(method, url, requestOptions);
      const body = response?.body;
      const text = response?.text ?? (body === undefined ? '' : JSON.stringify(body));
      const headers = response?.headers ?? {};
      const bytes = response?.bytes;
      const result: RuntimeHttpResponse = {
        status: response?.status ?? 404,
        responseText: text,
        response: bytes
          ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
          : undefined,
        responseURL: response?.responseURL ?? url,
        getResponseHeader(name: string) {
          const target = name.toLowerCase();
          for (const [key, value] of Object.entries(headers)) {
            if (key.toLowerCase() === target) return value;
          }
          if (target === 'content-type') return body === undefined ? null : 'application/json';
          return null;
        },
      };
      return result;
    },
  };

  const pdfText = options.pdfText ?? {};
  const pdfWorker: RuntimePdfWorkerApi = {
    async getFullText(itemID, maxPages) {
      const attachment = items.find((item) => item.id === itemID);
      if (!attachment) throw new Error('附件不存在');
      const text = pdfText[attachment.key];
      if (text === undefined) throw new Error('没有可抽取的文本');
      const totalPages = Math.max(1, Math.ceil(text.length / 1500));
      return { text, totalPages, extractedPages: maxPages === null || maxPages === undefined ? totalPages : maxPages };
    },
  };

  const attachments: RuntimeAttachmentsApi = {
    async getFileResolvers() {
      return [];
    },
    async addFileFromURLs() {
      return null;
    },
  };

  const fake: FakeZotero = {
    version: '10.0.6',
    items,
    collections,
    libraries,
    httpCalls,
    savedPrefs,
    files,
    windows,
    debug() {
      // 保持安静：断言负责发现问题。
    },
    logError(error) {
      void error;
    },
    getMainWindows: () => windows,
    getMainWindow: () => windows[0] ?? null,
    initializationPromise: Promise.resolve(),
    Items: itemsApi,
    // 构造器返回新对象（JS 允许构造器返回对象），与 `new Zotero.Item(type)` 行为一致。
    Item: function FakeItemConstructor(itemType: string): RuntimeItem {
      return newItem(`NEW${nextId}`, 1, itemType);
    } as unknown as new (itemType: string) => RuntimeItem,
    Libraries: {
      userLibraryID: 1,
      get(id) {
        return libraries.find((entry) => entry.libraryID === id) ?? false;
      },
      getAll: () => libraries,
    },
    Collections: collectionsApi,
    Search: function FakeSearch(): RuntimeSearchApi {
      return {
        libraryID: 1,
        addCondition() {
          // fake 不实现条件搜索；真实路径改用 Items.getAll 全库扫描。
        },
        async search() {
          return [];
        },
      };
    } as unknown as new () => RuntimeSearchApi,
    HTTP: http,
    Prefs: {
      get(pref) {
        return savedPrefs.has(pref) ? savedPrefs.get(pref) : undefined;
      },
      set(pref, value) {
        savedPrefs.set(pref, value);
      },
    },
    File: {
      async putContentsAsync(path, contents) {
        files.set(path, contents);
      },
      async getContentsAsync(path) {
        const value = files.get(path);
        if (value === undefined) throw new Error(`文件不存在: ${path}`);
        return value;
      },
      async createDirectoryIfMissingAsync() {
        // fake 不需要真实目录。
      },
    },
    DataDirectory: { dir: options.dataDirectory ?? '/fake/zotero' },
    PDFWorker: pdfWorker,
    Attachments: attachments,
    registeredPanes,
    PreferencePanes: {
      register: async (options: Record<string, unknown>) => {
        registeredPanes.push(options);
        return String(options.id ?? 'fake-pane');
      },
    },
    addItem(init) {
      return createItem(init);
    },
    findItem(key) {
      return items.find((item) => item.key === key);
    },
  };

  // `RuntimeZotero` 契约里没有 Translate（真实实现由 pdf-bibliography 按需探测），
  // 这里在构造后补一个替身，让"按 DOI 建条目是否写入期刊/年份/作者"可离线验证。
  if (options.translateRecords) {
    const records = options.translateRecords;
    (fake as unknown as { Translate: unknown }).Translate = {
      Search: class {
        #identifier: { DOI: string } | null = null;
        #search: Record<string, string> | null = null;
        setIdentifier(value: { DOI: string }): void {
          this.#identifier = value;
        }
        setSearch(value: Record<string, string>): void {
          this.#search = value;
        }
        async getTranslators(): Promise<unknown[]> {
          return ['fake-doi-translator'];
        }
        setTranslator(): void {
          // 只有一个替身翻译器，不需要选择。
        }
        async translate(): Promise<Array<Record<string, unknown>>> {
          const doi = this.#identifier?.DOI?.toLowerCase() ?? null;
          const title = this.#search?.title ?? null;
          return records.filter((record) => {
            const recordDoi = typeof record.DOI === 'string' ? record.DOI.toLowerCase() : null;
            if (doi) return recordDoi === doi;
            if (!title) return false;
            return typeof record.title === 'string' && record.title === title;
          });
        }
      },
    };
  }

  return fake;
}

/** 新建一个主窗口并登记到 fake Zotero；菜单注册由 app 负责。 */
export function addMainWindow(fake: FakeZotero, state: FakeWindowOptions = {}): FakeWindow {
  const window = new FakeWindow(state);
  (fake.windows as FakeWindow[]).push(window);
  return window;
}

export interface StubHttpClientCall {
  url: string;
  method: string;
}

/** 记录型 HttpClient：断言“没有真实请求”，并按 URL 返回预设响应。 */
export function createStubHttpClient(respond: (
  url: string,
  method: string,
) => { status: number; body?: unknown } | undefined): { client: HttpClient; calls: StubHttpClientCall[] } {
  const calls: StubHttpClientCall[] = [];
  const answer = (url: string, method: string) => {
    calls.push({ url, method });
    const result = respond(url, method) ?? { status: 404 };
    return {
      status: result.status,
      url,
      headers: {},
      body: result.body === undefined ? '' : JSON.stringify(result.body),
      bodyValue: result.body,
    };
  };
  return {
    calls,
    client: {
      async request(url, requestOptions: HttpRequestOptions = {}) {
        const { bodyValue, ...response } = answer(url, requestOptions.method ?? 'GET');
        void bodyValue;
        return response;
      },
      async getJson<T>(url: string, requestOptions: HttpRequestOptions = {}) {
        const { bodyValue, ...response } = answer(url, requestOptions.method ?? 'GET');
        return { data: (bodyValue ?? null) as T, response };
      },
    },
  };
}
