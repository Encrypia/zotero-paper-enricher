#!/usr/bin/env node
import { createHash } from 'node:crypto';
/**
 * esbuild 打包：把 TypeScript 源码打成 Zotero 能用
 * `Services.scriptloader.loadSubScript` 加载的单文件 IIFE。
 *
 * 产物（全部落在 dist/，由 build.py 打包进 XPI）：
 *   dist/manifest.json
 *   dist/bootstrap.js
 *   dist/prefs.js
 *   dist/content/app.js            ← 插件主入口（IIFE，暴露 PaperEnricherRuntime）
 *   dist/content/scan-window.js    ← 窗口脚本，自挂载
 *   dist/content/ai-window.js
 *   dist/content/recommend-window.js
 *   dist/content/settings-window.js
 *   dist/content/*.xhtml           ← 从 src/ui/content 复制
 *
 * 约束：不打包 node_modules（依赖全部内联进 bundle，XPI 里没有任何 script 依赖）。
 */
import { build } from 'esbuild';
import { cp, mkdir, readdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

const ESBUILD_OPTIONS = {
  bundle: true,
  format: 'iife',
  platform: 'browser',
  // Zotero 10 基于 Firefox ESR；115 是保守下限，避免用到 ESR115 之后才有的语法。
  target: ['firefox115'],
  charset: 'utf8',
  legalComments: 'none',
  logLevel: 'warning',
  sourcemap: false,
  treeShaking: true,
  define: { 'process.env.NODE_ENV': '"production"' },
};

const ENTRIES = [
  ['src/app/actors/cst-access-child.mjs', 'content/cst-access-child.mjs', null],
  ['src/app/windows/reference-order.ts', 'content/reference-order-window.js', null],
  ['src/app/windows/affiliation-list.ts', 'content/affiliation-list-window.js', null],
  ['src/app/windows/journal-list.ts', 'content/journal-list-window.js', null],
  ['src/app/windows/pdf-identity.ts', 'content/pdf-identity-window.js', null],
  ['src/app/workers/reference-layout.ts', 'content/reference-layout-worker.js', null],
  ['src/app/workers/storage.ts', 'content/storage-worker.js', null],
  // [入口, 产物, 全局名]
  ['src/app/entry.ts', 'content/app.js', 'PaperEnricherRuntime'],
  ['src/app/windows/scan.ts', 'content/scan-window.js', null],
  ['src/app/windows/ai.ts', 'content/ai-window.js', null],
  ['src/app/windows/recommend.ts', 'content/recommend-window.js', null],
  ['src/app/windows/settings.ts', 'content/settings-window.js', null],
  ['src/app/windows/settings-pane.ts', 'content/settings-pane.js', null],
  ['src/app/windows/journals.ts', 'content/journals-window.js', null],
  ['src/app/windows/top-journals.ts', 'content/top-journals-window.js', null],
  ['src/app/windows/agent.ts', 'content/agent-window.js', null],
  ['src/app/windows/pairing.ts', 'content/pairing-window.js', null],
  ['src/app/windows/handoff.ts', 'content/handoff-window.js', null],
  ['src/app/windows/progress.ts', 'content/progress-window.js', null],
  // 内置年度指标（6.5 MB 静态表）单独成包：只有第一次查指标时才由 scriptloader 加载，
  // 不进入 Zotero 启动时同步解析的 app.js。
  ['src/app/public-metrics-data.ts', 'content/public-metrics-data.js', 'PaperEnricherPublicMetrics'],
];

const STATIC_FILES = [
  ['src/manifest.json', 'manifest.json'],
  ['src/bootstrap.js', 'bootstrap.js'],
  ['src/prefs.js', 'prefs.js'],
];

/**
 * 13（Agent 接入面）通过 `src/app` 引用，必须一起进入 `content/app.js`。
 * 这里用构建期标记防止"接线代码写了但没打包"的静默退化。
 */
const AGENT_BUNDLE_MARKERS = ['zotero-paper-enricher-agent', 'recoverInterruptedJobs', 'agent-endpoint.json'];

const SKIP_EXTENSIONS = new Set(['.md', '.map']);

async function copyStatic() {
  for (const [from, to] of STATIC_FILES) {
    const target = path.join(dist, to);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(root, from), target);
  }
  const uiContent = path.join(root, 'src', 'ui', 'content');
  const entries = await readdir(uiContent);
  for (const entry of entries) {
    if (!entry.endsWith('.xhtml') && !entry.endsWith('.css')) continue;
    await cp(path.join(uiContent, entry), path.join(dist, 'content', entry));
  }
  // 菜单/首选项面板用的小图标。
  const icons = path.join(root, 'src', 'ui', 'icons');
  const iconFiles = await readdir(icons);
  for (const entry of iconFiles) {
    if (!entry.endsWith('.png')) continue;
    await cp(path.join(icons, entry), path.join(dist, 'content', 'icons', entry));
  }
  // 内置 Top 名单已通过 scripts/gen-top-lists.mjs 生成 src/app/top-lists-data.ts，
  // 构建期内联进 bundle，不再把 JSON 放进 XPI（避免运行时读文件导致中文乱码）。
}

async function assertNoForbiddenFiles(directory) {
  const problems = [];
  const walk = async (current) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') problems.push(`不应打包 node_modules：${full}`);
        await walk(full);
        continue;
      }
      // 仓库用 dist/.gitkeep 占位；打包时会被 build.py 过滤掉，不算产物。
      if (entry.name === '.gitkeep' && current === directory) continue;
      if (entry.name === '.gitkeep') problems.push(`不应打包占位文件：${full}`);
      if (SKIP_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        problems.push(`不应打包 ${path.extname(entry.name)} 文件：${full}`);
      }
    }
  };
  await walk(directory);
  if (problems.length) throw new Error(`产物包含不允许的文件：\n${problems.join('\n')}`);
}

/** 清空 dist/，但保留仓库的 .gitkeep 占位（它不会进入 XPI）。 */
async function cleanDist() {
  if (!existsSync(dist)) return;
  for (const entry of await readdir(dist)) {
    if (entry === '.gitkeep') continue;
    await rm(path.join(dist, entry), { recursive: true, force: true });
  }
}

export async function buildDist() {
  await cleanDist();
  await mkdir(path.join(dist, 'content'), { recursive: true });

  for (const [entry, outfile, globalName] of ENTRIES) {
    const options = { ...ESBUILD_OPTIONS, entryPoints: [path.join(root, entry)], outfile: path.join(dist, outfile) };
    if (outfile.endsWith('.mjs')) options.format = 'esm';
    if (globalName) options.globalName = globalName;
    await build(options);
  }

  await copyStatic();
  // Gecko retains shared chrome CSS across hot upgrades; key the URL by content.
  const css = await readFile(path.join(dist, 'content', 'controls.css'));
  const cssRevision = createHash('sha256').update(css).digest('hex').slice(0, 12);
  for (const name of await readdir(path.join(dist, 'content'))) {
    if (!name.endsWith('.xhtml')) continue;
    const file = path.join(dist, 'content', name);
    const source = await readFile(file, 'utf8');
    await writeFile(file, source.replaceAll('content/controls.css', `content/controls.css?v=${cssRevision}`));
  }

  const missing = ENTRIES.map(([, outfile]) => outfile).filter(
    (outfile) => !existsSync(path.join(dist, outfile)),
  );
  if (missing.length) throw new Error(`缺少构建产物：${missing.join('、')}`);

  await assertNoForbiddenFiles(dist);

  const appBundle = await readFile(path.join(dist, 'content', 'app.js'), 'utf8');
  const missingMarkers = AGENT_BUNDLE_MARKERS.filter((marker) => !appBundle.includes(marker));
  if (missingMarkers.length) {
    throw new Error(`content/app.js 缺少 Agent 接入面代码（标记：${missingMarkers.join(', ')}）`);
  }

  let total = 0;
  for (const [entry, outfile] of ENTRIES) {
    const info = await stat(path.join(dist, outfile));
    total += info.size;
    console.log(`  ${outfile.padEnd(30)} ${String(info.size).padStart(8)} B  (${entry})`);
  }
  console.log(`esbuild 完成：${ENTRIES.length} 个 bundle，共 ${total} B → ${path.relative(root, dist)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildDist().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
