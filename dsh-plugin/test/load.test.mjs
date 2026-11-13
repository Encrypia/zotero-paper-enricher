import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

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
