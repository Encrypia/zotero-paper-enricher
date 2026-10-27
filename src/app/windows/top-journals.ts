import type { ServiceMap } from '../../contracts/services.js';
import { createSettingsController } from '../../ui/settings-state.js';
import type { UiPreferences, UiPreferenceStore } from '../../ui/settings-state.js';
import { createMemoryPreferenceStore } from '../../ui/settings-state.js';
import { mountTopJournalsWindow, type TopJournalInfo } from '../../ui/dom/top-journals-window.js';
import type { JournalCatalogEntry } from '../../ui/journal-catalog.js';
import { formatFetchedAt } from '../../ui/display.js';
import { currentWindow } from '../../ui/dom/dom-types.js';

/** 与「期刊信息」窗口同源：按刊名/别名取本地期刊信息，用于名单表的其余列。 */
interface JournalCatalogLookup {
  list(): Promise<JournalCatalogEntry[]>;
}

interface TopJournalsArgs {
  importDefaultTopList?: () => Promise<number>;
  /** 保存名单后把名单写进期刊信息目录：新期刊补记录，已有期刊重算 Top 标识。 */
  applyTopList?: () => Promise<{ added: number; updated: number; total: number }>;
  services: ServiceMap;
  preferences?: UiPreferences;
  preferenceStore?: UiPreferenceStore;
  /** 随插件打包的内置 Top 名单。 */
  topLists?: readonly { scheme: string; label: string; edition: string | null; journals: readonly string[] }[];
  /** 本地期刊目录；有它时名单表显示简称/别名、ISSN、分区、IF、更新时间。 */
  catalog?: JournalCatalogLookup;
}

const args = (currentWindow()?.arguments?.[0] as TopJournalsArgs | undefined) ?? null;
const doc = currentWindow()?.document ?? null;
const status = doc?.getElementById('config-status') ?? null;

if (!args?.services || !doc) {
  if (status) status.textContent = '缺少服务参数，请从「设置 → 论文补全 → Top 期刊名单」打开。';
} else {
  const controller = createSettingsController({
    settings: args.services.settings,
    preferences: args.preferenceStore ?? createMemoryPreferenceStore(args.preferences),
    ai: args.services.ai,
  });

  // 期刊目录只读一次：名单表用它显示简称/别名、ISSN、分区、IF、更新时间，并与「期刊信息」窗口一致。
  const index = new Map<string, TopJournalInfo>();
  const normalize = (value: string): string =>
    value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const remember = (title: string | null, info: TopJournalInfo): void => {
    if (!title?.trim()) return;
    const key = normalize(title);
    if (!index.has(key)) index.set(key, info);
  };
  async function loadCatalog(): Promise<void> {
    if (!args?.catalog) return;
    try {
      for (const entry of await args.catalog.list()) {
        const info: TopJournalInfo = {
          aliases: entry.aliases,
          issn: entry.issn ?? entry.issnL ?? null,
          quartile: entry.quartile ?? null,
          impactFactor: entry.impactFactor ?? null,
          updatedAt: entry.updatedAt ? formatFetchedAt(entry.updatedAt) : null,
        };
        remember(entry.title, info);
        remember(entry.journalKey, info);
        for (const alias of entry.aliases) remember(alias, info);
      }
    } catch {
      // 目录读不到就只显示刊名，不影响名单编辑
    }
  }

  const view = mountTopJournalsWindow({
    doc,
    builtinLists: args.topLists ?? [],
    journalInfo: (title) => index.get(normalize(title)) ?? null,
    onSave: (list) => {
      void (async () => {
        try {
          await controller.updatePreferences({ topJournalList: list });
          // 保存名单会同时把名单里的期刊写进「期刊信息」目录（没有记录的补一条，已有的只重算 Top 标识）。
          let tail = '';
          if (args.applyTopList) {
            try {
              const outcome = await args.applyTopList();
              const parts = [
                outcome.added > 0 ? `新加入期刊信息 ${outcome.added} 个` : '',
                outcome.updated > 0 ? `更新 ${outcome.updated} 个期刊的 Top 标识` : '',
              ].filter(Boolean);
              tail = parts.length ? `；${parts.join('，')}` : '；期刊信息无变化';
            } catch (error) {
              tail = `；期刊信息同步失败：${error instanceof Error ? error.message : String(error)}`;
            }
          }
          view.setStatus(`已保存名单：共 ${list.length} 条${tail}。`);
          // 重算 Top 标识后期刊的更新时间可能变了，刷新一次目录再画表。
          await loadCatalog();
          view.setList(list);
        } catch (error) {
          view.setStatus(`保存失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    },
    onReload: () => {
      void load();
    },
  });

  /**
   * 载入当前名单。
   *
   * 不再自动导入内置名单：名单内容属于用户偏好，必须由用户自己确认（选内置名单后点
   * 「一键加入名单」，或直接在批量编辑里写）。名单为空时提示下一步该怎么做。
   */
  async function load(): Promise<void> {
    await loadCatalog();
    const model = await controller.load();
    view.setList(model.preferences.topJournalList);
    const count = model.preferences.topJournalList.length;
    view.setStatus(count
      ? `已保存 ${count} 条 Top 期刊。`
      : '名单为空：选择下方内置名单后点「一键加入名单」，或直接在「批量编辑」里填写。');
  }

  void load();
}
