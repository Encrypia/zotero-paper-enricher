import assert from 'node:assert/strict';
import test from 'node:test';
import { setup, ITEM_KEY, provenance } from './helpers.js';
import { createStorageServices } from '../../../src/modules/storage/service.js';
import { createWorkAffiliation } from '../../../src/contracts/affiliation.js';

const ref = { libraryId: 1, itemKey: ITEM_KEY };
const value = (name = 'Test University', manualEdited = false) => createWorkAffiliation({ manualEdited, institutions: [{ institutionName: name, countryCode: 'CN', countryName: 'China', rorId: null, rawText: null, isCorresponding: null, provenance: provenance() }], countries: ['CN'] });

test('机构正式持久化，可从新服务读取，含导出、历史与安全撤销', async () => {
  const fixture = setup();
  const written = await fixture.storage.affiliations!.writeAffiliation(ref, value(), fixture.ctx);
  assert.equal(written.value?.status, 'written');
  assert.ok(written.value?.undoToken);
  const next = createStorageServices({ reader: fixture.zotero, writer: fixture.zotero, backend: fixture.backend }).storage;
  assert.deepEqual((await next.affiliations!.readAffiliation(ref, fixture.ctx)).value, value());
  const records = await fixture.backend.listRecords('affiliation');
  assert.equal(records.length, 1);
  assert.equal((await fixture.backend.listHistory(`record:affiliation:1/${ITEM_KEY}`)).at(-1)?.action, 'write_affiliation');
  const undone = await next.undo(written.value!.undoToken!, fixture.ctx);
  assert.equal(undone.value?.status, 'written');
  assert.equal((await next.affiliations!.readAffiliation(ref, fixture.ctx)).value, null);
});

test('自动补全保留手动机构；只读、取消和坏来源不写入', async () => {
  const fixture = setup();
  await fixture.storage.affiliations!.writeAffiliation(ref, value('Manual University', true), fixture.ctx);
  const skipped = await fixture.storage.affiliations!.writeAffiliation(ref, value('Remote University'), fixture.ctx);
  assert.equal(skipped.value?.status, 'skipped');
  assert.equal((await fixture.storage.affiliations!.readAffiliation(ref, fixture.ctx)).value?.institutions[0]?.institutionName, 'Manual University');
  const readOnly = setup({ readOnlyLibraryIds: [1] });
  assert.equal((await readOnly.storage.affiliations!.writeAffiliation(ref, value(), readOnly.ctx)).value?.status, 'denied');
  assert.equal((await readOnly.backend.listRecords('affiliation')).length, 0);
  const invalid = value();
  invalid.institutions[0]!.provenance.fetchedAt = 'invalid';
  assert.equal((await fixture.storage.affiliations!.writeAffiliation(ref, invalid, fixture.ctx)).status, 'failed');
  const stopped = setup();
  const abort = new AbortController();
  abort.abort();
  stopped.ctx.signal = abort.signal;
  assert.equal((await stopped.storage.affiliations!.writeAffiliation(ref, value(), stopped.ctx)).status, 'cancelled');
  assert.equal((await stopped.backend.listRecords('affiliation')).length, 0);
});

test('自动补缺在 storage 合并：保留已有机构，只填缺失国家，不覆盖已知国家', async () => {
  const fixture = setup();
  const first = value();
  first.institutions[0]!.countryCode = null;
  first.institutions[0]!.countryName = null;
  first.countries = [];
  await fixture.storage.affiliations!.writeAffiliation(ref, first, fixture.ctx);
  const second = value();
  second.institutions.push(value('Another University').institutions[0]!);
  await fixture.storage.affiliations!.writeAffiliation(ref, second, fixture.ctx);
  const conflicting = value();
  conflicting.institutions[0]!.countryCode = 'US';
  conflicting.institutions[0]!.countryName = 'United States';
  conflicting.countries = ['US'];
  await fixture.storage.affiliations!.writeAffiliation(ref, conflicting, fixture.ctx);
  const stored = (await fixture.storage.affiliations!.readAffiliation(ref, fixture.ctx)).value!;
  assert.equal(stored.institutions.length, 2);
  assert.equal(stored.institutions[0]!.countryCode, 'CN');
  assert.deepEqual(stored.countries, ['CN'], '国家列表依据最终保留的机构，不混入被拒绝覆盖的国家');
});

test('仅国家的记录可独立保存，随后补机构不丢失已存国家', async () => {
  const fixture=setup();
  const countryOnly=createWorkAffiliation({countries:['US']});
  await fixture.storage.affiliations!.writeAffiliation(ref,countryOnly,fixture.ctx);
  const institutionOnly=value('University');institutionOnly.countries=[];
  institutionOnly.institutions[0]!.countryCode=null;institutionOnly.institutions[0]!.countryName=null;
  await fixture.storage.affiliations!.writeAffiliation(ref,institutionOnly,fixture.ctx);
  const stored=(await fixture.storage.affiliations!.readAffiliation(ref,fixture.ctx)).value!;
  assert.deepEqual(stored.countries,['US']);assert.equal(stored.institutions[0]!.institutionName,'University');
});

test('机构已有但国家查无结果：保留机构，跳过无新增信息的写入与审计',async()=>{
  const fixture=setup();const known=value('Existing Historical Institute');
  known.countries=[];known.institutions[0]!.countryCode=null;known.institutions[0]!.countryName=null;
  await fixture.storage.affiliations!.writeAffiliation(ref,known,fixture.ctx);
  const before=JSON.stringify(await fixture.backend.listRecords('affiliation'));
  const history=await fixture.backend.listHistory('record:affiliation:1/ITEM0001');
  const result=await fixture.storage.affiliations!.writeAffiliation(ref,createWorkAffiliation(),fixture.ctx);
  assert.equal(result.value?.status,'skipped');
  assert.equal(JSON.stringify(await fixture.backend.listRecords('affiliation')),before);
  assert.equal((await fixture.backend.listHistory('record:affiliation:1/ITEM0001')).length,history.length);
});
