import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createWorkAffiliation } from '../../src/contracts/affiliation.js';
import { fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';

test('实际 composition 机构接线：跨应用重启读取文件存储，手动机构不被远端覆盖', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'PERSIST', fields: { title: 'Persistence', DOI: '10.1234/persistence' } }] });
  const options = { zotero, disabledModules: ['agent'] };
  const first = createPaperEnricherApp(options);
  const ctx = first.createJobContext('persistence', new AbortController().signal);
  const item = { libraryId: 1, itemKey: 'PERSIST' };
  const affiliation = createWorkAffiliation({ manualEdited: true, countries: ['CN'], institutions: [{ institutionName: 'Manual University', countryCode: 'CN', countryName: 'China', rorId: null, rawText: null, isCorresponding: null, provenance: fixtureProvenance() }] });
  await first.start();
  assert.ok(first.services.storage.affiliations);
  assert.equal((await first.services.storage.affiliations.writeAffiliation(item, affiliation, ctx)).value?.status, 'written');
  await first.stop();
  const next = createPaperEnricherApp(options);
  await next.start();
  try {
    assert.deepEqual((await next.services.storage.affiliations!.readAffiliation(item, ctx)).value, affiliation);
    const identity = (await next.services.identity.resolve(item, ctx)).value!;
    const found = await next.services.affiliation.findAffiliation(identity, ctx);
    assert.equal(found.value?.institutions[0]?.institutionName, 'Manual University');
    assert.equal(zotero.httpCalls.length, 0, '手动结果经过真实模块存储端口读取，不联网');
  } finally { await next.stop(); }
});
