import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockJobContext } from '../../../src/contracts/mocks/index.js';
import {
  createCitationsService,
  createDisabledReferenceParser,
  isReferenceParserEnabled,
} from '../../../src/modules/citations/index.js';
import { createFakeHttp, emptyPage, createStubProvider, seedIdentity, settingsStore } from './helpers.js';

describe('PDF 参考文献解析只留接口', () => {
  it('默认关闭，调用方必须显式提供实现', async () => {
    const parser = createDisabledReferenceParser();
    assert.equal(parser.enabledByDefault, false);
    assert.equal(isReferenceParserEnabled(undefined), false);
    assert.equal(isReferenceParserEnabled(parser), false);

    const result = await parser.parse(
      { text: '1. Some reference', sourceLabel: 'attachment-1' },
      createMockJobContext(),
    );
    assert.equal(result.status, 'not_requested');
    assert.equal(result.value, null);
    assert.match(result.note ?? '', /默认关闭|未实现/);
  });

  it('服务不因未提供解析器而拒绝工作，也不会假装解析过 PDF', async () => {
    const provider = createStubProvider({
      id: 'stub',
      label: 'Stub',
      async pages() {
        return emptyPage();
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'stub' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [provider],
    });
    const result = await service.fetchEdges(seedIdentity(), 'references', { depth: 1, maxEdges: 5 }, createMockJobContext());
    assert.equal(result.status, 'not_found');
    assert.doesNotMatch(result.note ?? '', /PDF/);
  });
});
