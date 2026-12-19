import type { HeaderSelectionStore } from '../../ui/header-selection.js';
import type { JobContext, JobProgress } from '../../contracts/jobs.js';
import type { ServiceMap } from '../../contracts/services.js';
import type { WorkIdentity } from '../../contracts/identity.js';
import { createScanController } from '../../ui/scan-controller.js';
import { mountScanWindow } from '../../ui/dom/scan-window.js';
import { currentWindow } from '../../ui/dom/dom-types.js';
import type { ItemRef } from '../../contracts/identity.js';interface ScanArgs {
  institutionAccess?:import('../../ui/institution-access.js').InstitutionAccess;
  fetchCitationEdges?:ServiceMap['citations']['fetchEdges'];
  orderReferenceList?:ServiceMap['citations']['fetchEdges'];
  sortReferences?:(item:ItemRef,ctx:JobContext,direction?:import('../../contracts/citations.js').CitationDirection,sorting?:boolean)=>Promise<{ok:boolean;message:string}>;
  editAffiliations?:(item:ItemRef,kind:'country'|'institution',ctx:JobContext)=>Promise<{ok:boolean;message:string}>;
  editJournals?:(item:ItemRef,identity:WorkIdentity|null,ctx:JobContext)=>Promise<{ok:boolean;message:string}>;
  readPdfVerified?:(item:ItemRef)=>Promise<boolean>;
  readPdfIssue?:(item:ItemRef)=>Promise<import('../../ui/types.js').PdfIdentityIssue|null>;
  resolvePdfIssue?:(item:ItemRef,ctx:JobContext)=>Promise<{ok:boolean;message:string;createdItems?:ItemRef[]}>;
  verifyPdf?:(item:ItemRef,ctx:JobContext)=>Promise<{ok:boolean;message:string;hasPdf:boolean;pending?:boolean;createdItems?:ItemRef[]}>;
  /** 展开条目时校验 DOI 能否真正解析；结果供详情里的 DOI 行显示。 */
  checkDoi?:(doi:string)=>Promise<{status:'valid'|'not_found'|'invalid'|'unknown';reason:string|null}>;
  refreshLocalFacts?: (item:ItemRef)=>Promise<{hasFulltext:boolean;fulltextPages?:number|null;hasPdfRecord?:boolean;damagedPdfCount?:number;damagedPdfNames?:string[];doi?:string|null;title?:string|null;tags?:Array<{tag:string}>}>;
  doiCache?:import('../../ui/doi-cache.js').DoiNegativeCacheLike;
  headerSelections?: HeaderSelectionStore;
  supportsItem?: (item: ItemRef) => Promise<boolean>;
  services: ServiceMap;
  items?: ItemRef[];
  collection?: { libraryId: number; collectionKey: string } | null;
  collectionName?: string | null;
  mode?: 'selected_items' | 'collection' | 'collection_recursive' | 'library';
  /** 整个文库范围时的文库 ID 与名称（仅用于文案）。 */
  libraryId?: number | null;
  libraryName?: string | null;
  titles?: Record<string, string>;
  localFacts?: Record<string, {
    hasFulltext: boolean;
    hasAbstract: boolean;
    abstractChars: number;
    fulltextPages?: number | null;
    journalTitle?: string | null;
    /** 中文期刊/学位论文路线与说明，见 app/item-route.ts。 */
    route?: 'international' | 'chinese-journal' | 'thesis' | null;
    routeHint?: string | null;
    /** 条目 DOI 与题名（补全前用于识别示例/测试 DOI）。 */
    doi?: string | null;
    title?: string | null;
    /** 中文库检索地址（已按学校代理包装）。 */
    cnSearch?: readonly { label: string; url: string }[];
    /** 条目已有的关键词标签（已去掉 `pe/kw:` 前缀）。 */
    keywordTags?: string[];
  }>;
  /** 本地期刊信息目录（读取缓存指标）。 */
  catalog?: { freshMetrics(journalKey: string): Promise<unknown[] | null> };
  /** 主窗口提供的「在系统浏览器打开链接」；返回 false 表示打不开。 */
  openExternal?: (url: string) => boolean;
  openLocalPdf?: (item: ItemRef) => Promise<void>;
  createContext?: (
    jobId: string,
    signal: AbortSignal,
    onProgress: (update: Partial<JobProgress>) => void,
  ) => JobContext;
}

const args = (currentWindow()?.arguments?.[0] as ScanArgs | undefined) ?? null;
const services = args?.services;

if (!services) {
  // 参数缺失说明窗口被单独打开；明确提示而不是静默空白。
  const doc = currentWindow()?.document;
  if (doc) {
    const status = doc.getElementById('config-status');
    if (status) status.textContent = '缺少服务参数，请从 Zotero 的文献或收藏夹右键菜单打开。';
  }
} else {
  const titles = args?.titles ?? {};
  const controller = createScanController({
    importLocalPdf:args?.institutionAccess?.importLocalPdf,
    fetchCitationEdges:args?.fetchCitationEdges,
    orderReferenceList:args?.orderReferenceList,
    readPdfVerified:args?.readPdfVerified,
    sortReferences:args?.sortReferences,
    editAffiliations:args?.editAffiliations,
    editJournals:args?.editJournals,
    readPdfIssue:args?.readPdfIssue,
    resolvePdfIssue:args?.resolvePdfIssue,
    refreshLocalFacts: args?.refreshLocalFacts,
    doiCache: args?.doiCache,
    verifyPdf:args?.verifyPdf,
    headerSelections: args?.headerSelections,
    services,
    label: (item: ItemRef) => titles[`${item.libraryId}/${item.itemKey}`] ?? `${item.libraryId}/${item.itemKey}`,
    initialScope: {
      mode: args?.mode ?? (args?.collection ? 'collection' : 'selected_items'),
      items: args?.items ?? [],
      collection: args?.collection ?? null,
      collectionLabel: args?.collectionName ?? null,
    },
    createContext: args?.createContext
      ? (jobId, signal, onProgress) => args.createContext!(jobId, signal, onProgress)
      : undefined,
    localFacts: args?.localFacts,
    supportsItem: args?.supportsItem,
    journalCache: args?.catalog
      ? { freshMetrics: (key: string) => args!.catalog!.freshMetrics(key) as Promise<never[] | null> }
      : undefined,
  });
  const dispose = mountScanWindow({
    controller,
    readMetricTemplate: async () => (await services.settings.readModule('metrics'))?.fields.find(field => field.field === 'partition')?.template ?? null,
    resolveTitle: (item) => titles[`${item.libraryId}/${item.itemKey}`] ?? null,
    openExternal: args?.openExternal ?? null,
    openFulltext: args?.institutionAccess?.openFulltext,
    openLocalPdf: args?.openLocalPdf,
    checkDoi: args?.checkDoi,
  });
  const unsubscribeFulltext=args?.institutionAccess?.subscribeFulltext?.(event=>{void controller.refreshFulltext(event.item,event.message)});
  currentWindow()?.addEventListener('unload',()=>{unsubscribeFulltext?.();dispose()});
}
