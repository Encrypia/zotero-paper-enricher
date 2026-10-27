import type { JobContext } from '../contracts/jobs.js';
export interface KeywordFrequency { term: string; aliases: string[]; documents: number }
/** 逐篇改写时回报进度（已处理的篇数），用于窗口显示「正在处理…」而不锁住界面。 */
export type KeywordProgress = (updated: number) => void;
export interface KeywordCatalog {
  list(ctx: JobContext): Promise<KeywordFrequency[]>;
  remove(term: string, ctx: JobContext, onProgress?: KeywordProgress): Promise<number>;
  merge(from: string, target: string, ctx: JobContext, onProgress?: KeywordProgress): Promise<number>;
}
