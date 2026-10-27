import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createJournalMaintenance } from '../../src/app/journal-maintenance.js';
import { createMemoryStorageBackend } from '../../src/modules/storage/backend.js';
import { createJournalCatalog } from '../../src/app/journal-catalog.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';

function record(kind: 'metrics' | 'abstract', key: string) {
  return {
    kind,
    key,
    schemaVersion: CONTRACTS_VERSION,
    payload: kind === 'metrics'
      ? { journalKey: key, metrics: [], schemaVersion: CONTRACTS_VERSION }
      : { text: '摘要'.repeat(30), provenance: null, schemaVersion: CONTRACTS_VERSION },
  };
}

describe('期刊记录的删除与一键清除', () => {
  it('删除和清空后期刊条目消失，Top及历史名称不回填，重建目录仍为空',async()=>{
    const backend=createMemoryStorageBackend();
    for(const title of ['Nature','Science'])await backend.putRecord({...record('metrics',title),payload:{journalKey:title,journal:{issn:null,issnL:null,title,aliases:[]},metrics:[],schemaVersion:CONTRACTS_VERSION}} as never);
    const options={backend,knownJournals:async()=>['Nature','Science'],topJournals:async()=>['Nature','Science']};
    const catalog=createJournalCatalog(options),maintenance=createJournalMaintenance({backend});
    assert.equal((await catalog.list()).length,2);
    assert.ok((await catalog.list()).every(r=>r.top===true));
    assert.equal(await maintenance.remove('Nature'),true);
    assert.deepEqual((await catalog.list()).map(r=>r.title),['Science']);
    assert.equal(await maintenance.clear(),1);
    assert.deepEqual(await catalog.list(),[]);
    assert.deepEqual(await createJournalCatalog(options).list(),[]);
  });

  it('单条删除移除同刊多个存储键，保留同名但ISSN不同的期刊',async()=>{
    const backend=createMemoryStorageBackend();
    for(const [key,issn] of [['a','1111-1111'],['alias','1111-1111'],['other','2222-2222']])await backend.putRecord({...record('metrics',key!),payload:{journalKey:key,journal:{issn,issnL:null,title:'Same title',aliases:[]},metrics:[],schemaVersion:CONTRACTS_VERSION}} as never);
    const maintenance=createJournalMaintenance({backend});
    assert.equal(await maintenance.remove('a'),true);
    assert.deepEqual((await backend.listRecords('metrics')).map(r=>r.key),['other']);
  });
  it('删除单个期刊只删那一条 metrics 记录', async () => {
    const backend = createMemoryStorageBackend();
    await backend.putRecord(record('metrics', 'Nature') as never);
    await backend.putRecord(record('metrics', 'Science') as never);
    await backend.putRecord(record('abstract', '1/AAAA') as never);
    let changes = 0;
    const maintenance = createJournalMaintenance({ backend, onChanged: () => { changes += 1; } });

    assert.equal(await maintenance.remove('Nature'), true);
    assert.equal(changes, 1);
    assert.equal(await backend.getRecord('metrics', 'Nature'), null);
    assert.ok(await backend.getRecord('metrics', 'Science'), '其它期刊不受影响');
    assert.ok(await backend.getRecord('abstract', '1/AAAA'), '条目的摘要记录不受影响');
    assert.equal(await maintenance.remove('Nature'), false, '已删除的记录返回 false');
  });

  it('一键清除删掉全部期刊记录，不动其它种类', async () => {
    const backend = createMemoryStorageBackend();
    await backend.putRecord(record('metrics', 'Nature') as never);
    await backend.putRecord(record('metrics', 'Science') as never);
    await backend.putRecord(record('abstract', '1/AAAA') as never);
    let changes = 0;
    const maintenance = createJournalMaintenance({ backend, onChanged: () => { changes += 1; } });

    assert.equal(await maintenance.clear(), 2);
    assert.equal(changes, 1);
    assert.equal((await backend.listRecords('metrics')).length, 0);
    assert.equal((await backend.listRecords('abstract')).length, 1, '摘要记录保留');
  });

  it('一键清除走批量删除（只落盘一次）并回报进度', async () => {
    const records = new Map<string, unknown>();
    for (const key of ['A', 'B', 'C']) records.set(key, record('metrics', key));
    const calls: string[][] = [];
    const batchBackend = {
      async deleteRecord(_kind: 'metrics', key: string) {
        calls.push(['single', key]);
        return records.delete(key);
      },
      async deleteRecords(_kind: 'metrics', keys: readonly string[]) {
        calls.push(['batch', ...keys]);
        let removed = 0;
        for (const key of keys) if (records.delete(key)) removed += 1;
        return removed;
      },
      async listRecords() {
        return [...records.keys()].map((key) => ({ kind: 'metrics' as const, key, payload: null }));
      },
    };
    const progress: Array<[number, number]> = [];
    const maintenance = createJournalMaintenance({ backend: batchBackend as never });

    assert.equal(await maintenance.clear((done, total) => progress.push([done, total])), 3);
    assert.deepEqual(calls, [['batch', 'A', 'B', 'C']], '整批一次删除，不逐条删');
    assert.deepEqual(progress, [[0, 3], [3, 3]], '进度从 0/total 报到 total/total');
  });

  it('后端没有批量删除能力时逐条删，并逐条回报进度', async () => {
    const records = new Set(['A', 'B']);
    const progress: Array<[number, number]> = [];
    const legacyBackend = {
      async deleteRecord(_kind: 'metrics', key: string) { return records.delete(key); },
      async listRecords() { return [...records].map((key) => ({ kind: 'metrics' as const, key, payload: null })); },
    };
    const maintenance = createJournalMaintenance({ backend: legacyBackend as never });
    assert.equal(await maintenance.clear((done, total) => progress.push([done, total])), 2);
    assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]]);
  });

  it('没有期刊记录时清除不触发变更通知', async () => {
    const backend = createMemoryStorageBackend();
    let changes = 0;
    const maintenance = createJournalMaintenance({ backend, onChanged: () => { changes += 1; } });
    assert.equal(await maintenance.clear(), 0);
    assert.equal(changes, 0);
  });
});
