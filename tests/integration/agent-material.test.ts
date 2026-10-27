import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import type { AgentClientIdentity } from '../../src/contracts/agent.js';

test('Agent 材料接线：读取真实 storage 摘要与 PDF 适配器，完全不发外部请求', async t => {
  const zotero = createFakeZotero({ items: [{ key: 'BIB00001', fields: { title: 'Test', abstractNote: 'Existing original abstract' }, attachments: [{ key: 'PDF00001', contentType: 'application/pdf', fileExists: true }] }], pdfText: { PDF00001: 'Local PDF fragment text for read-only verification. '.repeat(8) } });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();
  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('material-test');
  const client: AgentClientIdentity = { clientId: 'test-reader', displayName: 'Test', pairedAt: ctx.now(), permissions: ['read'], revokedAt: null };
  const ref = { libraryId: 1, itemKey: 'BIB00001' };
  const abstract = await runtime.surface.getAbstract(client, ref, 20000, ctx);
  assert.equal(abstract.value?.text, 'Existing original abstract');
  const chunks = await runtime.surface.getTextChunks(client, ref, { maxPages: 5, startFragment: 0, maxFragments: 10, maxCharacters: 12000 }, ctx);
  assert.ok(['success', 'partial'].includes(chunks.status), chunks.note ?? chunks.error?.message);
  assert.ok(chunks.value!.fragments.length > 0);
  assert.equal(chunks.value?.fragments[0]?.locator.page, null);
  assert.equal(chunks.value?.fragments[0]?.locator.kind, 'fragment');
  assert.equal(zotero.httpCalls.length, 0);
  assert.equal(zotero.findItem('BIB00001')?.getField('abstractNote'), 'Existing original abstract');
});
