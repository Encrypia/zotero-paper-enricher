#!/usr/bin/env node
/**
 * 一次性清理插件里"无归属"的记录（Zotero 必须处于退出状态）。
 *
 * 无归属指：
 * - 记录键是 `库/条目key`，但该条目已不存在（被删除/被合并）；
 * - 记录键是 `doi:<doi>|<方向>`，但库里没有任何条目的 DOI 等于它。
 *
 * 只改插件自己的 store.json，不动 Zotero 文库。默认 dry-run，加 --apply 才真正写入。
 *
 * 用法：
 *   node scripts/purge-orphan-records.mjs            # 只报告
 *   node scripts/purge-orphan-records.mjs --apply    # 备份后写入
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);

const dataDir = process.env.ZOTERO_DATA_DIR ?? 'E:/Zotero';
const pluginDir = join(dataDir, 'paper-enricher');
const storePath = join(pluginDir, 'store.json');
const apply = process.argv.includes('--apply');

function zoteroRunning() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Process -Name zotero -ErrorAction SilentlyContinue | Measure-Object).Count'], { encoding: 'utf8' });
    return Number(out.trim()) > 0;
  } catch {
    return false;
  }
}

if (!existsSync(storePath)) {
  console.error(`找不到 ${storePath}`);
  process.exit(1);
}
if (zoteroRunning()) {
  console.error('Zotero 正在运行：请先完全退出 Zotero，再运行本脚本（否则插件会用内存里的旧数据覆盖回去）。');
  process.exit(2);
}

/** 只读打开 zotero.sqlite，收集仍然存在的 DOI 与条目键。 */
function readLibrary() {
  const sqlite3 = require('node:sqlite');
  const db = new sqlite3.DatabaseSync(`file:${join(dataDir, 'zotero.sqlite')}?mode=ro&immutable=1`, { open: true });
  const itemKeys = new Set();
  for (const row of db.prepare('select libraryID || "/" || key as ref from items').all()) itemKeys.add(row.ref);
  const dois = new Set();
  for (const row of db.prepare(`
    select v.value as doi from itemData d
    join fields f on f.fieldID = d.fieldID and f.fieldName = 'DOI'
    join itemDataValues v on v.valueID = d.valueID`).all()) {
    const clean = String(row.doi ?? '').trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '');
    if (clean) dois.add(clean);
  }
  db.close();
  return { itemKeys, dois };
}

const store = JSON.parse(readFileSync(storePath, 'utf8'));
const { itemKeys, dois } = readLibrary();
const itemScoped = new Set(['affiliation', 'ai_note', 'keyword_index', 'abstract']);

const doomed = [];
for (const [storeKey, record] of Object.entries(store.records ?? {})) {
  const kind = record.kind;
  const key = record.key;
  if (itemScoped.has(kind)) {
    if (!itemKeys.has(key)) doomed.push({ storeKey, kind, key, reason: '条目已不存在' });
    continue;
  }
  if (kind === 'citations') {
    const doi = key.split('|')[0].replace(/^doi:/, '');
    if (!dois.has(doi)) doomed.push({ storeKey, kind, key, reason: '库里没有该 DOI' });
  }
}

console.log(`store.json 记录数: ${Object.keys(store.records ?? {}).length}`);
console.log(`无归属记录: ${doomed.length}`);
for (const entry of doomed.slice(0, 20)) console.log(`  - [${entry.kind}] ${entry.key}  (${entry.reason})`);
if (doomed.length > 20) console.log(`  … 其余 ${doomed.length - 20} 条`);

if (!apply) {
  console.log('\n(dry-run) 加 --apply 才会写入；写入前会备份 store.json。');
  process.exit(0);
}
if (!doomed.length) {
  console.log('\n没有需要清理的记录。');
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = `${storePath}.before-orphan-clean-${stamp}`;
copyFileSync(storePath, backup);
console.log(`\n已备份: ${backup}`);

for (const entry of doomed) {
  delete store.records[entry.storeKey];
  // 历史/撤销里指向这些记录的条目一并清掉，避免界面还能撤销出一个不存在的记录。
  for (const bucket of ['history', 'undo']) {
    const table = store[bucket];
    if (!table || typeof table !== 'object') continue;
    for (const [id, item] of Object.entries(table)) {
      const text = JSON.stringify(item ?? null);
      if (text.includes(entry.storeKey) || text.includes(entry.key)) delete table[id];
    }
  }
}
writeFileSync(storePath, JSON.stringify(store));
console.log(`已写入 ${storePath}（删除 ${doomed.length} 条，剩余 ${Object.keys(store.records).length} 条）`);
