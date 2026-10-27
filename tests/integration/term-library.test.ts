import assert from 'node:assert/strict';
import test from 'node:test';
import { createTermLibrary } from '../../src/app/term-library.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createKeywordIndex } from '../../src/contracts/keywords.js';
import { fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { aiTagTerms } from '../../src/ui/display.js';
import { similarTerms, termKey } from '../../src/ui/terms.js';

test('词表加入、大小写去重、显式合并与跨实例回读，普通条目不受影响', async () => {
  const app = createPaperEnricherApp({ zotero: createFakeZotero(), inMemory: true });
  const prefs = createMemoryPrefAccess(), ctx = createMockJobContext();
  const library = createTermLibrary(app.services.storage.keywords, prefs);
  await library.add('SERS', ctx); await library.add('sers', ctx);
  assert.equal((await library.list(ctx)).length, 1);
  await library.merge('Surface Enhanced Raman Scattering', 'SERS', ctx);
  const reopened = createTermLibrary(app.services.storage.keywords, prefs);
  assert.ok((await reopened.list(ctx))[0]!.aliases.includes('Surface Enhanced Raman Scattering'));
  const index = createKeywordIndex({ provenance: fixtureProvenance(), topics: ['sers', 'Surface Enhanced Raman Scattering'].map(term => ({ term, normalized: termKey(term), source: 'model', language: null, evidenceRefs: [] })) });
  const canonical = await reopened.canonicalize(index, ctx);
  assert.deepEqual(aiTagTerms(canonical), ['SERS']);
  await reopened.remove('SERS', ctx); assert.equal((await reopened.list(ctx)).length, 0);
  library.savePending(['Laser', 'laser', '拉曼']); assert.deepEqual(reopened.pending(), ['laser', '拉曼']);
});

test('AI 标签全类别大小写去重、最多 10 个，相似词只产生候选', () => {
  const term = (name: string) => ({ term: name, normalized: termKey(name), source: 'model' as const, language: null, evidenceRefs: [] });
  const index = createKeywordIndex({ provenance: fixtureProvenance(), topics: [term('SERS'), term('sers'), ...Array.from({ length: 12 }, (_, i) => term(`topic ${i}`))], methods: [term('SERS')] });
  assert.equal(aiTagTerms(index).length, 10); assert.equal(aiTagTerms(index).filter(value => termKey(value) === 'sers').length, 1);
  assert.ok(similarTerms('Raman spectroscopy', ['Raman spectroscopies', 'unrelated field']).includes('Raman spectroscopies'));
  assert.deepEqual(similarTerms('SPR', ['SERS']), [], '短缩写不能仅靠相似字母合并');
});
