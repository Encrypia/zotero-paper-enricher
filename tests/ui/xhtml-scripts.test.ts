import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 窗口脚本的加载位置。
 *
 * 曾经五份 XHTML 都写成 `<script>` 在 `</head>` 之前：脚本执行时 `<body>` 还是空的，
 * `document.getElementById` 全部返回 null，于是监听器没绑上、初始文字永远不变——
 * 看起来就是「窗口卡在正在读取状态、按钮全无反应」。
 * 这条测试钉住"脚本必须在 body 之后"，防止再次回退。
 */
const CONTENT_DIR = join(process.cwd(), 'src', 'ui', 'content');

describe('窗口脚本加载顺序', () => {
  it('全部 XHTML 必须通过真正的 XML 解析，拒绝裸 hidden 等 HTML 写法', () => {
    const result = spawnSync('python', ['-c', 'from pathlib import Path; import xml.etree.ElementTree as ET; [ET.parse(p) for p in Path("src/ui/content").glob("*.xhtml")]'], { cwd: process.cwd(), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  });
  const all = readdirSync(CONTENT_DIR).filter((name) => name.endsWith('.xhtml'));
  // 首选项面板是 XHTML **片段**（默认 XUL 命名空间，脚本由 PreferencePanes 注入），
  // 不适用"脚本在 body 之后"这条规则。
  const files = all.filter((name) => !name.endsWith('-pane.xhtml'));
  const panes = all.filter((name) => name.endsWith('-pane.xhtml'));

  it('至少存在四个窗口', () => {
    assert.ok(files.length >= 4, `窗口数量异常：${files.join(', ')}`);
  });

  for (const file of panes) {
    it(`${file}：片段由 PreferencePanes 注入脚本，不含 <script>`, () => {
      const source = readFileSync(join(CONTENT_DIR, file), 'utf8');
      assert.equal(/<script\b/i.test(source), false, '片段不应自带 script，脚本由注册时的 scripts 注入');
      assert.equal(/<body\b/i.test(source), false, '片段不应包含 body');
    });
  }

  for (const file of files) {
    it(`${file}：<script> 出现在 <body> 之后`, () => {
      const source = readFileSync(join(CONTENT_DIR, file), 'utf8');
      const bodyIndex = source.indexOf('<body');
      const scriptIndex = source.search(/<script\b/i);
      assert.ok(bodyIndex >= 0, '缺少 body');
      assert.ok(scriptIndex >= 0, '缺少 script');
      assert.ok(
        scriptIndex > bodyIndex,
        'window 脚本必须在 body 之后加载，否则 getElementById 取不到元素',
      );
      // 脚本应靠近 </body>，而不是散落在 body 中间。
      const endBodyIndex = source.indexOf('</body>');
      assert.ok(scriptIndex < endBodyIndex, 'script 必须在 </body> 之前');
    });
  }
});
