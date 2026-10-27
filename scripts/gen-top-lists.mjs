#!/usr/bin/env node
/**
 * 把 `src/ui/top-lists/*.json` 生成 `src/app/top-lists-data.ts`。
 *
 * 为什么生成而不是运行时读 JSON：
 * 内置名单里全是中文标签，运行时用 `Zotero.File.getContentsFromURL`（同步 XHR +
 * `overrideMimeType('text/plain')`，没有 charset）读会被按系统字符集解码，
 * 中文标签变乱码。改成构建期内联，字符随源码进 bundle，由加载器按 UTF-8 解析。
 *
 * 用法：`node scripts/gen-top-lists.mjs`（改过 JSON 后重跑）。
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = path.join(root, 'src', 'ui', 'top-lists');
const target = path.join(root, 'src', 'app', 'top-lists-data.ts');

const files = (await readdir(sourceDir)).filter((name) => name.endsWith('.json') && name !== 'index.json');

const lists = [];
for (const file of files.sort()) {
  const raw = JSON.parse(await readFile(path.join(sourceDir, file), 'utf8'));
  const journals = Array.isArray(raw.journals)
    ? raw.journals.filter((title) => typeof title === 'string' && title.trim()).map((title) => title.trim())
    : [];
  if (!journals.length) {
    console.warn(`跳过 ${file}：没有期刊条目`);
    continue;
  }
  lists.push({
    scheme: raw.scheme ?? path.basename(file, '.json'),
    label: raw.displayLabel ?? path.basename(file, '.json'),
    edition: typeof raw.edition === 'string' ? raw.edition : null,
    editionYear: typeof raw.editionYear === 'number' ? raw.editionYear : null,
    journals,
  });
}

/**
 * 内置名单的固定顺序：Nature Index 放第一个（默认名单、首次导入用的就是它），
 * 其余按名单方案名排。新增名单时把 scheme 加进这个数组即可控制位置。
 */
const LIST_ORDER = ['nature_index', 'ccf', 'ft50', 'utd24'];

const orderOf = (scheme) => {
  const index = LIST_ORDER.indexOf(scheme);
  return index < 0 ? LIST_ORDER.length : index;
};

lists.sort((left, right) => orderOf(left.scheme) - orderOf(right.scheme) || left.label.localeCompare(right.label, 'zh-CN'));

const quote = (value) => JSON.stringify(value);
const body = lists
  .map((list) => {
    const journals = list.journals.map((title) => `    ${quote(title)},`).join('\n');
    return [
      '  {',
      `    scheme: ${quote(list.scheme)},`,
      `    label: ${quote(list.label)},`,
      `    edition: ${list.edition === null ? 'null' : quote(list.edition)},`,
      `    editionYear: ${list.editionYear === null ? 'null' : String(list.editionYear)},`,
      '    journals: [',
      journals,
      '    ],',
      '  },',
    ].join('\n');
  })
  .join('\n');

const output = `// 由 scripts/gen-top-lists.mjs 从 src/ui/top-lists/*.json 生成，请勿手工修改。
export interface BuiltinTopListData {
  scheme: string;
  label: string;
  edition: string | null;
  editionYear: number | null;
  journals: string[];
}

export const BUILTIN_TOP_LISTS: readonly BuiltinTopListData[] = [
${body}
];
`;

await writeFile(target, output, 'utf8');
const total = lists.reduce((sum, list) => sum + list.journals.length, 0);
console.log(`已生成 ${path.relative(root, target)}：${lists.length} 个名单，共 ${total} 条`);
