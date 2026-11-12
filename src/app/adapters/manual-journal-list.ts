import type { ItemRef, WorkIdentity } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { StorageService } from '../../contracts/storage.js';
import type { RuntimeZotero } from '../runtime.js';

/** 期刊二级窗口的一行：期刊名称可改，分区与 IF 只读、随名称自动更新。 */
export interface JournalListRow {
  /** 打开时的期刊键（用于识别这一行原来指向哪个期刊）。 */
  originalKey?: string | null;
  /** 选中的库内期刊键；为空表示还没match 到期刊列表。 */
  journalKey: string | null;
  journalTitle: string;
  quartile: string | null;
  impactFactor: string | null;
}

/** 供搜索的下拉项：库内期刊 + 该期刊最新的分区与 IF。 */
export interface JournalListOption {
  journalKey: string;
  title: string;
  quartile: string | null;
  impactFactor: string | null;
}

export interface JournalListEditor {
  title: string;
  rows: JournalListRow[];
  options: JournalListOption[];
  /** 保存：把选中的期刊记在条目的 `pe-journal` 行上。 */
  save(rows: JournalListRow[]): Promise<{ ok: boolean; message: string }>;
  cancel(): void;
}

type Presenter = (editor: JournalListEditor) => { close(): void } | null;

/** 只需要「列出库内期刊」就够：分区与 IF 由目录条目直接给出。 */
export interface JournalCatalogSource {
  list(): Promise<Array<{ journalKey: string; title: string | null; quartile: string | null; impactFactor: number | null }>>;
}

/** 期刊键优先级：ISSN(L) 优先，其次规范化刊名。 */
function keyOfJournal(journal: { issn: string | null; issnL: string | null; title: string | null }): string {
  const issn = (journal.issnL ?? journal.issn ?? '').replace(/[^0-9X]/gi, '').toUpperCase();
  if (issn.length === 8) return issn;
  return (journal.title ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * 期刊二级窗口：编辑条目所属的库内期刊。
 *
 * 与「国家列表」同一形态：一个可搜索的下拉，选中库内期刊后分区与 IF 自动填上；
 * 这两列只读，因为它们是期刊维度的数据，跟着期刊名称走。
 */
export function createManualJournalList(
  storage: StorageService,
  catalog: JournalCatalogSource,
  zotero: RuntimeZotero,
  present?: Presenter,
) {
  return async (item: ItemRef, _identity: WorkIdentity | null, ctx: JobContext): Promise<{ ok: boolean; message: string }> => {
    const resolved = await storage.resolveIdentity(item, ctx);
    const identity = _identity ?? resolved.value ?? null;
    const entries = await catalog.list().catch(() => []);
    const options: JournalListOption[] = entries
      .map(entry => ({
        journalKey: entry.journalKey,
        title: entry.title?.trim() || entry.journalKey,
        quartile: entry.quartile,
        impactFactor: entry.impactFactor === null || entry.impactFactor === undefined ? null : String(entry.impactFactor),
      }))
      .filter(option => Boolean(option.title))
      .sort((left, right) => left.title.localeCompare(right.title, 'zh-CN'));

    // 当前条目指向的期刊：优先按刊名在库内期刊里找。
    const currentTitle = identity?.journal.title?.trim() || null;
    const currentKey = currentTitle ? keyOfJournal({ ...identity!.journal, title: currentTitle }) : null;
    const matched = options.find(option => option.journalKey === currentKey)
      ?? options.find(option => option.title.toLowerCase() === (currentTitle ?? '').toLowerCase())
      ?? null;
    const rows: JournalListRow[] = [{
      originalKey: matched?.journalKey ?? null,
      journalKey: matched?.journalKey ?? null,
      journalTitle: matched?.title ?? currentTitle ?? '',
      quartile: matched?.quartile ?? null,
      impactFactor: matched?.impactFactor ?? null,
    }];

    return await new Promise(resolve => {
      let done = false;
      let dialog: { close(): void } | null = null;
      const finish = (result: { ok: boolean; message: string }) => {
        if (done) return;
        done = true;
        resolve(result);
        dialog?.close();
      };
      const editor: JournalListEditor = {
        title: identity?.title ?? '',
        rows,
        options,
        cancel: () => finish({ ok: false, message: '已关闭期刊窗口，未保存修改' }),
        async save(input) {
          if (done) return { ok: false, message: '窗口已关闭' };
          try {
            const chosen = input.find(row => row.journalKey);
            if (!chosen) return { ok: false, message: '请从下拉列表里选择一个库内期刊' };
            if (!storage.extra) return { ok: false, message: '???????????????????' };
            const written = await storage.extra.writeExtraLine(item, 'pe-journal', chosen.journalKey!, 'overwrite', ctx);
            if (!written.value || !['written', 'skipped'].includes(written.value.status)) {
              return { ok: false, message: written.error?.message ?? written.value?.reason ?? '未能写入期刊绑定' };
            }
            finish({ ok: true, message: `已把期刊绑定到「${chosen.journalTitle}」` });
            return { ok: true, message: '已保存' };
          } catch (error) {
            return { ok: false, message: String(error) };
          }
        },
      };
      const handle = present?.(editor)
        ?? zotero.getMainWindow?.()?.openDialog?.(
          'chrome://paper-enricher/content/journal-list.xhtml',
          '',
          'chrome,centerscreen,resizable,dialog=no,width=760,height=520',
          editor,
        ) as unknown as { close(): void } | null;
      if (!handle) {
        finish({ ok: false, message: '期刊窗口不可用' });
        return;
      }
      dialog = handle;
    });
  };
}
