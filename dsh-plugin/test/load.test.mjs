import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, cpSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 加载冒烟测试。
 *
 * `lib/index.js` 依赖 host 注入的 `@deepseek-ai/dsh-tools`，仓库里没有这个包，
 * 所以复制一份到临时目录、放一个桩，再真的 `apply()` 一次：
 * 只有这样才能证明"插件能被加载并注册出工具"，而不是仅仅语法正确。
 */
test('插件能被加载并注册出 7 个 zotero_* 工具', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-zpe-load-'));
  try {
    const modules = join(workspace, 'node_modules');
    mkdirSync(join(modules, '@deepseek-ai', 'dsh-tools'), { recursive: true });
    cpSync(root, join(modules, 'dsh-zotero-paper-enricher'), {
      recursive: true,
      filter: (source) => !source.includes('node_modules') && !source.endsWith('.test.mjs'),
    });
    writeFileSync(
      join(modules, '@deepseek-ai', 'dsh-tools', 'package.json'),
      JSON.stringify({ name: '@deepseek-ai/dsh-tools', version: '0.0.0-stub', type: 'module', main: 'index.js' }),
    );
    writeFileSync(
      join(modules, '@deepseek-ai', 'dsh-tools', 'index.js'),
      'export const defineTool = (definition) => definition;\n',
    );
    writeFileSync(
      join(workspace, 'run.mjs'),
      [
        "import { apply } from 'dsh-zotero-paper-enricher';",
        'const registered = [];',
        'apply({ tools: { register: (tool) => { registered.push(tool); return tool; } } }, { config: {} });',
        'process.stdout.write(JSON.stringify(registered.map((tool) => tool.name)));',
      ].join('\n'),
    );

    const result = spawnSync(process.execPath, [join(workspace, 'run.mjs')], { encoding: 'utf8' });
    assert.equal(result.status, 0, `加载失败：${result.stderr}`);
    const names = JSON.parse(result.stdout);
    assert.deepEqual(names.sort(), [
      'zotero_add_to_collection',
      'zotero_citation_network',
      'zotero_collections',
      'zotero_connect',
      'zotero_item_details',
      'zotero_recommend_items',
      'zotero_search_items',
    ]);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

/**
 * 语法检查。
 *
 * `lib/index.js` 依赖 host 注入的 `@deepseek-ai/dsh-tools`，在仓库里无法直接 import，
 * 但它一旦出现重复声明这类解析错误，加载时会整插件失效——所以单独做一次 --check。
 */
test('lib/index.js 与 lib/zotero.js 能通过语法检查', () => {
  for (const file of ['lib/index.js', 'lib/zotero.js', 'lib/format.js']) {
    const result = spawnSync(process.execPath, ['--check', join(root, file)], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${file} 语法错误：${result.stderr}`);
  }
});

test('lib/index.js 不再重复定义 format.js 导出的辅助函数', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(join(root, 'lib/index.js'), 'utf8');
  for (const name of ['splitItemKeys', 'summarize', 'textBlock', 'clampInt']) {
    assert.ok(
      !new RegExp(`function ${name}\\s*\\(`).test(source),
      `index.js 不应重新定义 ${name}（应从 format.js 导入）`,
    );
  }
});
