import type { JobProgress } from '../contracts/jobs.js';
import { createJobProgress } from '../contracts/jobs.js';
import type { ItemRef } from '../contracts/identity.js';
import type { OutcomeStatus } from '../contracts/status.js';
import type { WriteStatus } from '../contracts/storage.js';
import { errorMessage, warningMessage, type UiMessage } from './messages.js';
import {
  createFieldSelection,
  createScopeSelection,
  itemKeyOf,
  selectedFields,
  validateScope,
  type FieldSelection,
  type ScanField,
  type ScannedItem,
  type ScopeSelection,
} from './types.js';
import { planWrites, type PlannedWriteKind, type WritePlan } from './write-plan.js';

/**
 * 补全窗口状态机（纯函数）。
 *
 *   idle ──scan──▶ scanning ──ok──▶ preview ──run──▶ running ──▶ completed
 *                     │                              │  ▲
 *                     └──fail──▶ failed               │  └─retry─ preview
 *                                                    ├─cancel─▶ cancelling ─▶ cancelled
 *                                                    └─fail───▶ failed
 *
 * 修改范围或字段会作废预览，避免把旧的扫描结果当成新配置的预览。
 */
export type ScanPhase = 'idle' | 'scanning' | 'preview' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'failed';

export interface ItemWriteResult {
  kind: PlannedWriteKind;
  status: WriteStatus | 'pending' | 'cancelled';
  reason: string | null;
}

export interface RunItemOutcome {
  /** 因 DOI 无效/示例测试/负缓存而跳过的条目（单独计数，不算失败）。 */
  invalidDoi?:boolean;
  item: ItemRef;
  label: string;
  status: OutcomeStatus;
  writes: ItemWriteResult[];
  messages: string[];
  /** 跑完后这一篇的引文仍然带着「+」（还有未抓完的游标/限流待重试）。 */
  citationPending?: boolean;
}

export interface RunSummary {
  total: number;
  written: number;
  skipped: number;
  failed: number;
  cancelledCount: number;
  pending: number;
  /** 因 DOI 无效/示例测试/负缓存跳过的篇数。 */
  invalidDoi: number;
  /** 引文仍未补齐（单元格带 +）的篇数：它们不是「跳过」，而是下次补全要继续。 */
  citationsPending: number;
  items: RunItemOutcome[];
}

export interface SkippedRow {
  item: ItemRef;
  reason: string;
}

export interface ScanWindowState {
  activeItemKey: string | null;
  activeFields: ScanField[];
  phase: ScanPhase;
  scope: ScopeSelection;
  fields: FieldSelection;
  rows: ScannedItem[];
  skipped: SkippedRow[];
  progress: JobProgress;
  messages: UiMessage[];
  summary: RunSummary | null;
  confirmedKeys: string[];
  /** 重试时只处理这些条目键；空数组表示处理全部预览行。 */
  retryKeys: string[];
}

export type ScanAction =
  | {type:'reference_sort_started';key:string;label:string;activity?:string}
  | {type:'reference_sort_finished';phase:ScanPhase;progress:JobProgress}
  | { type: 'citation_sources_paused'; message: string }
  | { type: 'fields_active'; fields: ScanField[] }
  | { type: 'fill_started'; total: number }
  | { type: 'item_started'; key: string; label: string }
  | { type: 'item_updated'; row: ScannedItem }
  | { type:'pdf_items_inserted';after:ItemRef;rows:ScannedItem[] }
  | { type: 'scope_changed'; scope: ScopeSelection }
  | { type: 'field_toggled'; field: ScanField; enabled: boolean }
  | { type: 'options_reset'; fields: FieldSelection }
  | { type: 'local_loaded'; rows: ScannedItem[]; skipped: SkippedRow[]; label: string }
  | { type: 'local_failed'; message: string }
  | { type: 'scan_started'; label: string }
  | { type: 'scan_progress'; progress: Partial<JobProgress> }
  | { type: 'scan_succeeded'; rows: ScannedItem[]; skipped: SkippedRow[] }
  | { type: 'scan_failed'; message: string }
  | { type: 'scan_cancelled' }
  | { type: 'cancelling' }
  | { type: 'retry_prepared'; keys: string[] }
  | { type: 'run_started'; total: number }
  | { type: 'run_progress'; progress: Partial<JobProgress> }
  | { type: 'run_completed'; summary: RunSummary }
  | { type: 'run_cancelled'; summary: RunSummary }
  | { type: 'run_failed'; message: string }
  | { type: 'review_confirmed'; key: string }
  | { type: 'message'; message: UiMessage };

const MAX_MESSAGES = 20;

export function createScanState(patch: Partial<ScanWindowState> = {}): ScanWindowState {
  return {
    activeItemKey: null,
    activeFields: [],
    phase: patch.phase ?? 'idle',
    scope: createScopeSelection(patch.scope),
    fields: createFieldSelection(patch.fields),
    rows: patch.rows ?? [],
    skipped: patch.skipped ?? [],
    progress: patch.progress ?? createJobProgress(0),
    messages: patch.messages ?? [],
    summary: patch.summary ?? null,
    confirmedKeys: patch.confirmedKeys ?? [],
    retryKeys: patch.retryKeys ?? [],
  };
}

function withMessage(state: ScanWindowState, message: UiMessage): UiMessage[] {
  return [...state.messages, message].slice(-MAX_MESSAGES);
}

function mergeProgress(current: JobProgress, update: Partial<JobProgress>): JobProgress {
  return {
    total: update.total ?? current.total,
    completed: update.completed ?? current.completed,
    succeeded: update.succeeded ?? current.succeeded,
    failed: update.failed ?? current.failed,
    skipped: update.skipped ?? current.skipped,
    currentLabel: update.currentLabel === undefined ? current.currentLabel : update.currentLabel,
  };
}

function invalidate(state: ScanWindowState): ScanWindowState {
  return {
    ...state,
    phase: 'idle',
    rows: state.rows,
    skipped: state.skipped,
    summary: null,
    retryKeys: [],
    progress: createJobProgress(0),
    messages: withMessage(state, warningMessage('选项已改变，请重新扫描预览。')),
  };
}

function busy(state: ScanWindowState): boolean {
  return state.phase === 'scanning' || state.phase === 'running' || state.phase === 'cancelling';
}

export function reduceScan(state: ScanWindowState, action: ScanAction): ScanWindowState {
  switch (action.type) {
    case 'reference_sort_started':return {...state,phase:'scanning',activeItemKey:action.key,progress:{...state.progress,currentLabel:action.label+'—'+(action.activity??'参考文献排序')}};
    case 'reference_sort_finished':return {...state,phase:action.phase,activeItemKey:null,activeFields:[],progress:action.progress};
    case 'fields_active': return { ...state, activeFields: action.fields };
    case 'fill_started':
      return { ...state, phase: 'running', activeItemKey: null, summary: null, progress: createJobProgress(action.total) };
    case 'item_started':
      return { ...state, activeItemKey: action.key, progress: { ...state.progress, currentLabel: action.label } };
    case 'item_updated': {
      const key = itemKeyOf(action.row.item);
      const exists = state.rows.some(row => itemKeyOf(row.item) === key);
      return { ...state, rows: exists ? state.rows.map(row => itemKeyOf(row.item) === key ? {...action.row,newlyCreated:row.newlyCreated||action.row.newlyCreated} : row) : [...state.rows, action.row] };
    }
    case 'pdf_items_inserted': {
      const keys=new Set(action.rows.map(row=>itemKeyOf(row.item)));
      const rows=state.rows.filter(row=>!keys.has(itemKeyOf(row.item)));
      const index=rows.findIndex(row=>itemKeyOf(row.item)===itemKeyOf(action.after));
      rows.splice(index<0?rows.length:index+1,0,...action.rows);
      const items=state.scope.items.filter(item=>!keys.has(itemKeyOf(item)));
      const position=items.findIndex(item=>itemKeyOf(item)===itemKeyOf(action.after));
      items.splice(position<0?items.length:position+1,0,...action.rows.map(row=>row.item));
      return {...state,rows,scope:{...state.scope,items}};
    }
    case 'scope_changed': {
      if (busy(state)) return state;
      return invalidate({ ...state, rows: [], skipped: [], scope: createScopeSelection(action.scope) });
    }
    case 'field_toggled': {
      if (busy(state)) return state;
      const fields = { ...state.fields, [action.field]: action.enabled };
      return invalidate({ ...state, fields });
    }
    case 'options_reset': {
      if (busy(state)) return state;
      return invalidate({ ...state, fields: createFieldSelection(action.fields) });
    }
    case 'local_loaded': {
      if (busy(state)) return state;
      return {
        ...state,
        phase: 'preview',
        rows: action.rows,
        skipped: action.skipped,
        retryKeys: [],
        summary: null,
        progress: {
          ...createJobProgress(action.rows.length),
          completed: action.rows.length,
        },
        messages: withMessage(state, { tone: 'info', text: action.label }),
      };
    }
    case 'local_failed': {
      if (busy(state)) return state;
      return { ...state, phase: 'failed', activeItemKey: null, messages: withMessage(state, errorMessage(action.message)) };
    }
    case 'scan_started': {
      if (!canScan(state)) return state;
      return {
        ...state,
        phase: 'scanning',
        rows: state.rows,
        skipped: [],
        summary: null,
        retryKeys: [],
        progress: createJobProgress(state.scope.items.length),
        messages: withMessage(state, { tone: 'info', text: action.label }),
      };
    }
    case 'scan_progress': {
      if (state.phase !== 'scanning' && state.phase !== 'cancelling') return state;
      return { ...state, progress: mergeProgress(state.progress, action.progress) };
    }
    case 'scan_succeeded': {
      if (state.phase !== 'scanning' && state.phase !== 'cancelling') return state;
      return {
        ...state,
        phase: 'preview',
        rows: action.rows,
        skipped: action.skipped,
        progress: {
          ...state.progress,
          total: action.rows.length,
          completed: action.rows.length,
          currentLabel: null,
        },
        messages: withMessage(state, {
          tone: 'info',
          text: `扫描完成：${action.rows.length} 篇，计划写入 ${planWrites(action.rows, {
            fields: state.fields,
            confirmedKeys: new Set(state.confirmedKeys),
          }).writes.length} 项。`,
        }),
      };
    }
    case 'scan_failed': {
      if (state.phase !== 'scanning' && state.phase !== 'cancelling') return state;
      return {
        ...state,
        phase: 'failed',
        messages: withMessage(state, errorMessage(action.message)),
      };
    }
    case 'scan_cancelled': {
      if (state.phase !== 'scanning' && state.phase !== 'cancelling') return state;
      return { ...state, phase: 'idle', messages: withMessage(state, warningMessage('已停止扫描。')) };
    }
    case 'cancelling': {
      if (state.phase !== 'scanning' && state.phase !== 'running') return state;
      return { ...state, phase: 'cancelling', messages: withMessage(state, warningMessage('正在停止…')) };
    }
    case 'retry_prepared': {
      if (!canRetry(state)) return state;
      return {
        ...state,
        phase: 'preview',
        retryKeys: [...action.keys],
        summary: null,
        messages: withMessage(state, {
          tone: 'info',
          text: `准备重试 ${action.keys.length} 篇未完成的条目。`,
        }),
      };
    }
    case 'run_started': {
      if (!canRun(state)) return state;
      return {
        ...state,
        phase: 'running',
        progress: createJobProgress(action.total),
        summary: null,
        messages: withMessage(state, { tone: 'info', text: `开始执行：${action.total} 篇。` }),
      };
    }
    case 'run_progress': {
      if (state.phase !== 'running' && state.phase !== 'cancelling') return state;
      return { ...state, progress: mergeProgress(state.progress, action.progress) };
    }
    case 'run_completed': {
      if (state.phase !== 'running' && state.phase !== 'cancelling') return state;
      return {
        ...state,
        phase: 'completed',
        activeItemKey: null,
        summary: action.summary,
        retryKeys: [],
        progress: { ...state.progress, currentLabel: null },
        messages: withMessage(state, {
          tone: action.summary.failed ? 'warning' : 'success',
          text: `执行完成：写入 ${action.summary.written}，跳过 ${action.summary.skipped}，失败 ${action.summary.failed}${action.summary.invalidDoi ? `，DOI 无效 ${action.summary.invalidDoi}` : ''}。`,
        }),
      };
    }
    case 'run_cancelled': {
      if (state.phase !== 'running' && state.phase !== 'cancelling') return state;
      return {
        ...state,
        phase: 'cancelled',
        activeItemKey: null,
        summary: action.summary,
        retryKeys: [],
        progress: { ...state.progress, currentLabel: null },
        messages: withMessage(state, {
          tone: 'warning',
          text: `已取消：完成 ${action.summary.written + action.summary.skipped} 篇，未执行 ${action.summary.pending} 项写入。`,
        }),
      };
    }
    case 'citation_sources_paused': {
      return {...state,phase:'failed',activeItemKey:null,messages:withMessage(state,warningMessage(action.message))};
    }
    case 'run_failed': {
      if (state.phase !== 'running' && state.phase !== 'cancelling') return state;
      return { ...state, phase: 'failed', messages: withMessage(state, errorMessage(action.message)) };
    }
    case 'review_confirmed': {
      if (state.confirmedKeys.includes(action.key)) return state;
      return { ...state, confirmedKeys: [...state.confirmedKeys, action.key] };
    }
    case 'message': {
      return { ...state, messages: withMessage(state, action.message) };
    }
    default:
      return state;
  }
}

export function planForState(state: ScanWindowState): WritePlan {
  const rows = state.retryKeys.length
    ? state.rows.filter((row) => state.retryKeys.includes(itemKeyOf(row.item)))
    : state.rows;
  return planWrites(rows, {
    fields: state.fields,
    confirmedKeys: new Set(state.confirmedKeys),
  });
}

export function canScan(state: ScanWindowState): boolean {
  if (busy(state)) return false;
  if (validateScope(state.scope).length) return false;
  if (state.scope.items.length === 0) return false;
  return selectedFields(state.fields).length > 0;
}

/** 「补充缺失」：范围有效且选了字段就能跑（查询 + 写入一步完成）。 */
export function canFill(state: ScanWindowState): boolean {
  return canScan(state);
}

export function canRun(state: ScanWindowState): boolean {
  if (state.phase !== 'preview') return false;
  return planForState(state).writes.length > 0;
}

export function canCancel(state: ScanWindowState): boolean {
  return state.phase === 'scanning' || state.phase === 'running';
}

export function canRetry(state: ScanWindowState): boolean {
  if (!state.summary) return false;
  return state.summary.failed > 0 || state.summary.pending > 0;
}

export function canPreviewAgain(state: ScanWindowState): boolean {
  return !busy(state) && validateScope(state.scope).length === 0 && state.scope.items.length > 0;
}

/** 顶部只显示运行结果和异常；所选、待处理数量由进度控件表达。 */
export function statusLine(state: ScanWindowState): string {
  switch (state.phase) {
    case 'idle':
      return '正在读取本地状态…';
    case 'scanning':
      return '正在查询缺失信息…';
    case 'preview':
      return '';
    // 运行中的「第几篇 / 当前条目」由进度控件显示，顶部只保留停止过程这一句，
    // 避免同一句话在顶部和进度条后面各出现一次。
    case 'running':
      return '';
    case 'cancelling':
      return '正在停止…';
    case 'completed':
      return state.summary
        ? `完成：写入 ${state.summary.written}，跳过 ${state.summary.skipped}，失败 ${state.summary.failed}${
          state.summary.invalidDoi ? `，DOI 无效 ${state.summary.invalidDoi}` : ''
        }${
          state.summary.citationsPending ? `，引文待续抓 ${state.summary.citationsPending} 篇（+）` : ''
        }`
        : '已完成';
    case 'cancelled':
      return state.summary
        ? `已取消：完成 ${state.summary.written + state.summary.skipped} 篇，未执行 ${state.summary.pending} 项`
        : '已取消';
    case 'failed':
      return state.messages.at(-1)?.text ?? '执行失败';
    default:
      return '';
  }
}

/** 进度条的可用部分（0..1）；未知总数时为 0。 */
export function progressRatio(progress: JobProgress): number {
  if (!progress.total) return 0;
  return Math.min(1, Math.max(0, progress.completed / progress.total));
}
