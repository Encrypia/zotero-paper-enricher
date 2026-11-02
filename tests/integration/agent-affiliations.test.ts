import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createWorkAffiliation } from '../../src/contracts/affiliation.js';
import { fixtureProvenance } from '../../src/contracts/mocks/index.js';
import type { AgentClientIdentity } from '../../src/contracts/agent.js';

test('MCP 机构接线读取同一 storage；学位授予单位不替代作者机构，不抓取不调用 AI', async t => {
  const zotero = createFakeZotero({ items: [{ key: 'AUTHOR01', fields: { title: 'Journal article', university: 'Degree granting university' } }, { key: 'THESIS01', itemType: 'thesis', fields: { title: 'Thesis', university: 'Only degree granting university' } }] });
  const app = createPaperEnricherApp({ zotero, inMemory: true }); t.after(() => app.stop()); await app.start();
  const runtime = app.agent!.runtime; const ctx = runtime.createContext('affiliation-test');
  const client: AgentClientIdentity = { clientId: 'reader', displayName: 'Reader', pairedAt: ctx.now(), permissions: ['read'], revokedAt: null };
  const provenance = fixtureProvenance();
  const value = createWorkAffiliation({ institutions: [{ institutionName: 'Actual author institution', rorId: null, countryCode: 'CN', countryName: 'China', rawText: null, isCorresponding: null, provenance }], countries: ['CN'], manualEdited: true, provenance });
  const ref = { libraryId: 1, itemKey: 'AUTHOR01' };
  assert.equal((await app.services.storage.affiliations!.writeAffiliation(ref, value, ctx)).value?.status, 'written');
  const before = await app.services.storage.affiliations!.readAffiliation(ref, ctx);
  const result = await runtime.surface.getAffiliations(client, [ref, { libraryId: 1, itemKey: 'THESIS01' }], ctx);
  assert.equal(result.status, 'success'); assert.deepEqual(result.value?.items[0]?.affiliation, before.value);
  assert.equal(result.value?.items[1]?.affiliation, null); assert.equal(result.value?.items[1]?.hasAffiliation, false);
  assert.ok(!JSON.stringify(result).includes('Degree granting university'));
  assert.deepEqual((await app.services.storage.affiliations!.readAffiliation(ref, ctx)).value, before.value);
  assert.equal(zotero.httpCalls.length, 0);
  assert.equal((await runtime.surface.capabilities(client, ctx)).tools.find(tool => tool.name === 'get_affiliations')?.available, true);
});
