import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectSectionTitle,
  fragmentText,
  normalizeExtractedText,
} from '../../../src/modules/fulltext/index.js';

const PAPER = [
  'Abstract',
  'We study full text extraction for a paper enricher plugin.',
  '',
  '1. Introduction',
  'Prior work does not cover this exact case.',
  '',
  '2. Methods',
  'We download files and validate the PDF header.',
  '',
  'Results',
  'The pipeline found 42 papers.',
  '',
  'Discussion',
  'Limits are described below.',
  '',
  'References',
  'Doe J. 2020. A reference.',
].join('\n');

describe('文本片段定位', () => {
  it('用 fragment 定位、页码为 null，并按章节标注', () => {
    const { fragments, characterCount, truncated } = fragmentText(PAPER, { maxFragments: 40, fragmentSize: 40 });
    assert.equal(truncated, false);
    assert.equal(characterCount, PAPER.length);
    assert.ok(fragments.length > 0);

    for (const fragment of fragments) {
      assert.equal(fragment.locator.kind, 'fragment');
      assert.equal(fragment.locator.page, null);
      assert.equal(fragment.locator.fragmentId, fragment.fragmentId);
      assert.ok(fragment.locator.charStart !== null && fragment.locator.charEnd !== null);
      assert.ok((fragment.locator.charEnd ?? 0) > (fragment.locator.charStart ?? 0));
    }

    assert.equal(fragments[0]?.locator.section, 'Abstract');
    const sections = new Set(fragments.map((fragment) => fragment.locator.section));
    assert.ok(
      sections.size >= 3,
      `应识别多个章节，实际 ${[...sections].map((value) => String(value)).join(',')}`,
    );
  });

  it('片段文本与字符区间一致（不伪造位置）', () => {
    const { fragments } = fragmentText(PAPER, { maxFragments: 40, fragmentSize: 300 });
    for (const fragment of fragments) {
      const start = fragment.locator.charStart ?? 0;
      const end = fragment.locator.charEnd ?? 0;
      assert.equal(PAPER.slice(start, end), fragment.text);
    }
  });

  it('没有章节标题时 section 为 null，仍使用 fragment 定位', () => {
    const { fragments } = fragmentText('just body text without any headings at all', {
      maxFragments: 5,
      fragmentSize: 400,
    });
    assert.equal(fragments.length, 1);
    assert.equal(fragments[0]?.locator.section, null);
    assert.equal(fragments[0]?.locator.kind, 'fragment');
    assert.equal(fragments[0]?.locator.page, null);
  });

  it('超过 maxFragments 时标记截断，只返回前 N 个片段', () => {
    const long = `${'word '.repeat(4000)}`;
    const result = fragmentText(long, { maxFragments: 3, fragmentSize: 500 });
    assert.equal(result.truncated, true);
    assert.equal(result.fragments.length, 3);
    assert.equal(result.characterCount, long.trim().length);
  });

  it('章节识别只认短标题行，正文句子不算标题', () => {
    assert.equal(detectSectionTitle('Abstract'), 'Abstract');
    assert.equal(detectSectionTitle('3. Materials and Methods'), 'Methods');
    assert.equal(detectSectionTitle('References'), 'References');
    assert.equal(detectSectionTitle('The results suggest that our method works well in practice.'), null);
    assert.equal(detectSectionTitle('Results.'), null);
    assert.equal(detectSectionTitle(''), null);
  });

  it('规范化换行与空白', () => {
    assert.equal(normalizeExtractedText('a\r\n\r\n\r\nb   \r\n'), 'a\n\nb');
    assert.equal(normalizeExtractedText('   '), '');
  });
});
