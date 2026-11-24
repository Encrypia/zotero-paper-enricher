import type { AgentMetadataPort, AgentMetadataRepairEntry } from '../../contracts/agent.js';
import type { ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import { cancelled, failed, partial, succeeded, type ProviderResult } from '../../contracts/results.js';
import { createProviderError } from '../../contracts/errors.js';
import { createProvenance } from '../../contracts/provenance.js';
import type { ServiceMap } from '../../contracts/services.js';
import type { RuntimeZotero } from '../runtime.js';
import { readPdfBibliography } from '../adapters/pdf-bibliography.js';

/**
 * 书目字段回填端口。
 *
 * 解决的问题：通过 DOI 新建条目时只写了 `title + DOI`，得到"瘦条目"——
 * 期刊/年份/作者全空，`resolveJournal()` 也就查不到刊，连期刊指标都缺。
 *
 * 做法：
 * 1. 逐条读 DOI（题名只用于兜底解析，不作为写入依据）；
 * 2. 用 Zotero 的 DOI 翻译器解析书目；
 * 3. 交给 storage 的 `fillItemMetadata`：**只写空值**，已有内容一律跳过。
 *
 * 逐条独立：一条失败不影响其它条，最终状态如实反映（全成功才 success）。
 */

/**
 * 允许回填的字段白名单；不在其中的字段即使解析到也不写。
 *
 * 含会议/书籍的容器字段：会议论文在 Zotero 里是 `proceedingsTitle`，
 * 书章是 `bookTitle`；只写 `publicationTitle` 会让这类条目永远"补不上期刊"。
 * 写错类型的字段由 storage 逐个 try/catch 跳过，不会整条失败。
 */
/**
 * 按条目类型选字段名。
 *
 * Zotero 的字段集随类型变化：期刊是 `publicationTitle`，会议论文是 `proceedingsTitle`，
 * 书章是 `bookTitle`，书只有 `publisher`。字段名不对时写入会被忽略，
 * 结果就是"补过一遍但仍然没有期刊"。
 */
function fieldsForType(itemType: string, bib: Record<string, string>): Record<string, string> {
  const pick = (...names: string[]): string | null => {
    for (const name of names) {
      const value = bib[name];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
  };
  const fields: Record<string, string> = {};
  const set = (field: string, value: string | null): void => {
    if (value) fields[field] = value;
  };

  set('title', pick('title'));
  set('language', pick('language'));
  set('url', pick('url'));
  set('pages', pick('pages'));

  if (itemType === 'conferencePaper') {
    set('proceedingsTitle', pick('proceedingsTitle', 'publicationTitle'));
    set('conferenceName', pick('conferenceName'));
    set('publisher', pick('publisher'));
    set('place', pick('place'));
    set('ISBN', pick('ISBN'));
  } else if (itemType === 'bookSection') {
    set('bookTitle', pick('bookTitle', 'publicationTitle'));
    set('publisher', pick('publisher'));
    set('place', pick('place'));
    set('ISBN', pick('ISBN'));
  } else if (itemType === 'book') {
    set('publisher', pick('publisher'));
    set('place', pick('place'));
    set('ISBN', pick('ISBN'));
  } else {
    set('publicationTitle', pick('publicationTitle'));
    set('ISSN', pick('ISSN'));
    set('volume', pick('volume'));
    set('issue', pick('issue'));
    set('shortTitle', pick('shortTitle'));
    set('journalAbbreviation', pick('journalAbbreviation'));
  }
  return fields;
}

export interface AgentMetadataRepairOptions {
  zotero: RuntimeZotero;
  services: ServiceMap;
  /** 单批最多处理条目数。 */
  maxItems: number;
}

function manifest(ctx: JobContext, note: string | null = null) {
  return createProvenance({
    provider: 'zotero',
    fetchedAt: ctx.now(),
    schemaVersion: '1.0.0',
    method: 'fill-item-metadata',
    note,
  });
}

export function createAgentMetadataRepair(options: AgentMetadataRepairOptions): AgentMetadataPort {
  const { zotero, services } = options;

  const readIdentity = async (
    ref: ItemRef,
  ): Promise<{ doi: string | null; title: string | null; itemType: string }> => {
    const items = zotero.Items;
    if (!items?.getByLibraryAndKeyAsync) return { doi: null, title: null, itemType: 'journalArticle' };
    const item = await items.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
    if (!item || Array.isArray(item)) return { doi: null, title: null, itemType: 'journalArticle' };
    const doi = String(item.getField('DOI') ?? '').trim();
    const title = String(item.getField('title') ?? '').trim();
    return { doi: doi || null, title: title || null, itemType: item.itemType ?? 'journalArticle' };
  };

  return {
    async repair(items, ctx): Promise<ProviderResult<AgentMetadataRepairEntry[]>> {
      const limited = items.slice(0, Math.max(1, options.maxItems));
      const entries: AgentMetadataRepairEntry[] = [];

      for (const ref of limited) {
        if (ctx.signal.aborted) return cancelled();
        const base: AgentMetadataRepairEntry = {
          item: { ...ref },
          ok: false,
          writtenFields: [],
          writtenCreators: 0,
          skippedFields: [],
          reason: null,
        };
        try {
          const { doi, title, itemType } = await readIdentity(ref);
          if (!doi) {
            entries.push({ ...base, reason: '缺少 DOI，无法解析书目' });
            continue;
          }
          const bib = await readPdfBibliography(zotero, title ?? '', doi, ctx);
          const fields: Record<string, string> = fieldsForType(itemType, bib.fields);
          // 年份单独处理：Zotero 的 date 允许自由文本，这里只取四位年份，不猜。
          const year = /\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/.exec(String(bib.fields.date ?? ''));
          if (year?.[1]) fields.date = year[1];

          // Zotero 要求每条作者"要么 name，要么 firstName/lastName"，
          // 同时带两者会直接抛错（"Creator data cannot contain both ..."）。
          const creators: Array<{ firstName: string | null; lastName: string | null; name: string | null }> = [];
          for (const creator of bib.creators) {
            const name = creator.name?.trim();
            if (name) {
              creators.push({ firstName: null, lastName: null, name });
              continue;
            }
            const lastName = creator.lastName?.trim() ?? '';
            const firstName = creator.firstName?.trim() ?? '';
            if (!lastName && !firstName) continue;
            creators.push({ firstName: firstName || null, lastName: lastName || null, name: null });
          }

          if (!Object.keys(fields).length && !creators.length) {
            entries.push({ ...base, reason: '没有解析到可回填的书目' });
            continue;
          }

          const fill = services.storage.fillItemMetadata;
          if (!fill) {
            entries.push({ ...base, reason: '存储层不支持回填，需要更新插件' });
            continue;
          }
          const written = await fill.call(services.storage, { item: ref, fields, creators }, ctx);
          if (written.status === 'cancelled') return cancelled();
          if (!written.value) {
            entries.push({ ...base, reason: written.error?.message ?? written.note ?? '回填没有返回结果' });
            continue;
          }
          entries.push({
            item: { ...ref },
            ok: true,
            writtenFields: written.value.writtenFields,
            writtenCreators: written.value.writtenCreators,
            skippedFields: written.value.skippedFields,
            reason: null,
          });
        } catch (error) {
          entries.push({ ...base, reason: error instanceof Error ? error.message : String(error) });
        }
      }

      if (!entries.length) {
        return failed(createProviderError({ provider: 'agent', message: '没有可处理的条目' }));
      }
      const okCount = entries.filter((entry) => entry.ok).length;
      if (okCount === entries.length) return succeeded(entries, manifest(ctx));
      if (okCount === 0) {
        return failed(
          createProviderError({
            provider: 'agent',
            message: entries.map((entry) => entry.reason).filter(Boolean).join('；') || '全部条目回填失败',
          }),
        );
      }
      return partial(entries, manifest(ctx), `${entries.length - okCount} 条未能回填，原因见各条`);
    },
  };
}
