/**
 * Zotero 运行时类型补充（仅声明本项目用到的成员）。
 *
 * 依据：本机 Zotero 10.0.6（`E:\Zotero\app\application.ini` Version=10.0.6,
 * BuildID=20261007）中 `E:\Zotero\app\omni.ja` 的实际源码，只读核对后手写。
 * 未在此声明的 API 一律视为"未核实"，使用前必须重新核对源码，不得凭规划假定存在。
 *
 * 已核实的关键签名：
 * - `Zotero.Attachments.getFileResolvers(item, methods, automatic)`，methods 默认 `['doi','url','oa','custom']`
 * - `Zotero.Attachments.addFileFromURLs(item, urlResolvers, { onBeforeRequest, onAccessMethodStart })`
 * - `Zotero.PDFWorker.getFullText(itemID, maxPages, isPriority, password)`
 * - `Zotero.PreferencePanes.register({ pluginID, src, ... })`
 * - `Zotero.ItemPaneManager.registerSection({ paneID, pluginID, ... })`
 * - `Zotero.Proxies.getPotentialProxies(url)`
 */

declare namespace ZoteroTypes {
  interface Library {
    libraryID: number;
    editable: boolean;
    filesEditable: boolean;
    name: string;
  }

  interface Item {
    id: number;
    key: string;
    libraryID: number;
    itemType: string;
    deleted: boolean;
    isFeedItem?: boolean;
    parentItemID?: number | null;
    attachmentContentType?: string | null;
    isRegularItem(): boolean;
    isAttachment(): boolean;
    isNote(): boolean;
    getField(field: string, unformatted?: boolean): string;
    setField(field: string, value: string): void;
    saveTx(options?: Record<string, unknown>): Promise<number>;
    getAttachments(): number[];
    fileExists(): Promise<boolean>;
    getTags(): { tag: string; type?: number }[];
    addTag(tag: string, type?: number): boolean;
    removeTag(tag: string): void;
    getCollections(): number[];
    getNotes(): number[];
  }

  interface Collection {
    id: number;
    key: string;
    libraryID: number;
    name: string;
    getChildItems(asIDs?: boolean, includeDeleted?: boolean): Promise<unknown>;
  }

  interface HttpResponse {
    status: number;
    responseText: string;
    response: unknown;
    responseURL?: string;
    getResponseHeader?(name: string): string | null;
  }

  interface HTTPRequestOptions {
    responseType?: 'json' | 'text' | 'document' | 'arraybuffer';
    timeout?: number;
    headers?: Record<string, string>;
    body?: string;
    compressBody?: boolean;
    errorDelayMax?: number;
    noRetryOnThrottle?: boolean;
    successCodes?: number[];
    followRedirects?: boolean;
    cookieSandbox?: unknown;
  }

  interface FileResolveResult {
    attachment: Item | null;
  }

  interface FulltextResult {
    text: string;
    extractedPages?: number;
    totalPages?: number;
  }
}

declare const Zotero: {
  initializationPromise: Promise<void>;
  debug(message: string, level?: number): void;
  logError(error: unknown): void;
  getMainWindows(): Window[];
  getMainWindow(): Window | null;
  launchURL(url: string): void;
  Items: {
    get(id: number): ZoteroTypes.Item | false;
    getAsync(id: number | number[]): Promise<ZoteroTypes.Item | ZoteroTypes.Item[]>;
    getByLibraryAndKeyAsync(libraryID: number, key: string): Promise<ZoteroTypes.Item | false>;
  };
  Libraries: {
    userLibraryID: number;
    get(libraryID: number): ZoteroTypes.Library | false;
    getAll(): ZoteroTypes.Library[];
  };
  Collections: {
    get(id: number): ZoteroTypes.Collection | false;
    getByLibraryAndKeyAsync(libraryID: number, key: string): Promise<ZoteroTypes.Collection | false>;
  };
  HTTP: {
    request(method: string, url: string, options?: ZoteroTypes.HTTPRequestOptions): Promise<ZoteroTypes.HttpResponse>;
  };
  File: {
    putContentsAsync(path: string, contents: string): Promise<void>;
    createDirectoryIfMissingAsync(path: string): Promise<void>;
    getContentsAsync(path: string): Promise<string>;
    pathToFile(path: string): unknown;
  };
  DataDirectory: {
    dir: string;
    getDatabase(): string;
  };
  PDFWorker: {
    getFullText(
      itemID: number,
      maxPages?: number | null,
      isPriority?: boolean,
      password?: string | null,
    ): Promise<ZoteroTypes.FulltextResult>;
  };
  Attachments: {
    getFileResolvers(
      item: ZoteroTypes.Item,
      methods?: Array<'doi' | 'url' | 'oa' | 'custom'>,
      automatic?: boolean,
    ): Promise<unknown[]>;
    addFileFromURLs(
      item: ZoteroTypes.Item,
      urlResolvers: unknown[],
      options?: {
        onBeforeRequest?: (url: string, noDelay?: boolean) => void | Promise<void>;
        onAccessMethodStart?: (method: string) => void;
        saveTo?: string;
      },
    ): Promise<ZoteroTypes.Item | null>;
  };
  Translate: {
    Search: new () => {
      setIdentifier(identifier: Record<string, string>): void;
      getTranslators(): Promise<unknown[]>;
      setTranslator(translators: unknown): void;
      translate(options?: Record<string, unknown>): Promise<Record<string, unknown>[]>;
    };
  };
  Proxies: {
    getPotentialProxies(url: string): Record<string, unknown>;
  };
  Prefs: {
    get(pref: string): unknown;
    set(pref: string, value: unknown): void;
  };
  Search: new () => {
    libraryID: number;
    addCondition(condition: string, operator: string, value: string): void;
    search(): Promise<number[]>;
  };
  PreferencePanes: {
    register(options: Record<string, unknown>): Promise<void>;
  };
  ItemPaneManager: {
    registerSection(options: Record<string, unknown>): string;
    unregisterSection(id: string): void;
  };
  Promise: {
    delay(ms: number): Promise<void>;
  };
  PaperEnricher?: unknown;
};

/** Gecko 平台对象，仅在适配器中直接使用。 */
declare const Services: {
  io: { newURI(spec: string): unknown };
  scriptloader: { loadSubScript(url: string, scope?: unknown): void };
  prefs: { get(pref: string, defaultValue?: unknown): unknown; set(pref: string, value: unknown): void };
  log: { info(message: string): void; warn(message: string): void; error(message: string): void };
};

declare const Components: {
  classes: Record<string, { getService(name?: string): unknown; createInstance(name?: string): unknown }>;
  interfaces: Record<string, unknown>;
  utils: { import(uri: string, scope?: unknown, principals?: unknown, options?: unknown): unknown };
};

declare const Cc: typeof Components.classes;
declare const Ci: typeof Components.interfaces;
