import type { RuntimeItem, RuntimeZotero } from '../runtime.js';

/**
 * 从云端取回附件文件。
 *
 * 背景：WebDAV/Zotero 文件同步只在需要时下载文件，条目可能“有 PDF 附件记录、
 * 本地却没有文件”。以前这种情况会被当作“没有全文”，再去出版社下一份，结果同一篇
 * 多出第二个附件。这里先用 Zotero 自己的按需下载接口把文件取回来。
 *
 * 失败（未配置同步、离线、超时、被同步流程拒绝）不抛错，由调用方决定下一步。
 */
const FAILURE_BACKOFF_MS = 5 * 60_000;
const lastAttempt = new Map<string, number>();

export type CloudRestoreReason =
  | 'local'
  | 'downloaded'
  | 'not-pdf-attachment'
  | 'not-stored-file'
  | 'sync-unavailable'
  | 'sync-declined'
  | 'timeout'
  | 'not-downloaded'
  | 'backoff'
  | string;

export interface CloudRestoreResult {
  /** true 表示本地已经有文件（原本就有或刚取回）。 */
  restored: boolean;
  reason: CloudRestoreReason;
}

/** 测试用：清空失败退避记录。 */
export function resetCloudRestoreBackoff(): void {
  lastAttempt.clear();
}

export async function restoreStoredFile(
  zotero: RuntimeZotero,
  item: RuntimeItem,
  timeoutMs = 20_000,
): Promise<CloudRestoreResult> {
  if (item.attachmentContentType !== 'application/pdf') return { restored: false, reason: 'not-pdf-attachment' };
  try {
    if (await item.fileExists()) return { restored: true, reason: 'local' };
  } catch {
    // 读不到本地状态时继续尝试云端。
  }
  const key = `${item.libraryID}/${item.key}`;
  const now = Date.now();
  const last = lastAttempt.get(key);
  if (last !== undefined && now - last < FAILURE_BACKOFF_MS) return { restored: false, reason: 'backoff' };
  const runner = (zotero as unknown as {
    Sync?: { Runner?: { downloadFile?(target: RuntimeItem, callbacks?: unknown): Promise<unknown> } };
  }).Sync?.Runner;
  if (!runner?.downloadFile) return { restored: false, reason: 'sync-unavailable' };
  const storedCheck = (item as RuntimeItem & { isStoredFileAttachment?(): boolean }).isStoredFileAttachment;
  if (typeof storedCheck === 'function') {
    try {
      if (!storedCheck.call(item)) return { restored: false, reason: 'not-stored-file' };
    } catch {
      // 判定失败时按“可以尝试”处理。
    }
  }
  lastAttempt.set(key, now);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      runner.downloadFile(item),
      new Promise<'__timeout'>((resolve) => {
        timer = setTimeout(() => resolve('__timeout'), timeoutMs);
      }),
    ]);
    if (result === '__timeout') return { restored: false, reason: 'timeout' };
    if (result === false) return { restored: false, reason: 'sync-declined' };
    try {
      if (await item.fileExists()) return { restored: true, reason: 'downloaded' };
    } catch {
      // 落到下面的 not-downloaded。
    }
    return { restored: false, reason: 'not-downloaded' };
  } catch (error) {
    return { restored: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
