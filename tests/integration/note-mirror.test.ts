import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import test from 'node:test';
import {
  LIBRARY_HOST_TAG, LIBRARY_NOTE_TAG, NOTE_SCHEMA, NOTE_TAG, NOTE_TITLE,
  base64ToBytes, buildNoteData, buildNoteHtml, bytesToBase64, canonicalJson, decodeNoteBody,
  encodeNoteBody, flattenNoteData, noteHash, parseNoteHtml, supportsDeflate,
} from '../../src/app/adapters/zotero-note-mirror.js';
import { createFakeZotero } from './helpers/fake-runtime.js';

const item = (patch: Record<string, unknown> = {}) => ({
  kind: 'affiliation',
  key: '1/K1',
  schemaVersion: '1.0.0',
  updatedAt: '2026-11-10T00:00:00.000Z',
  payload: { affiliation: { institutions: [], countries: [], manualEdited: false } },
  ...patch,
});

test('base64 编解码覆盖二进制全范围与 UTF-8 文本', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_value, index) => index);
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
  for (const text of ['', 'a', 'ab', 'abc', '中文摘要', '{"a":1}']) {
    const round = new TextDecoder().decode(base64ToBytes(bytesToBase64(new TextEncoder().encode(text))));
    assert.equal(round, text);
  }
  assert.throws(() => base64ToBytes('abc'), /base64/);
});

test('规范化序列化与哈希：键序无关，内容变则哈希变', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), '{"a":[2,{"c":3,"d":4}],"b":1}');
  const host = { kind: 'item' as const, libraryId: 1, itemKey: 'K1' };
  const left = noteHash(host, { affiliation: item() as never });
  const right = noteHash(host, { affiliation: item({ updatedAt: '2026-11-11T00:00:00.000Z' }) as never });
  assert.notEqual(left, right, 'updatedAt 变了哈希就应变化');
  assert.equal(noteHash(host, { affiliation: item() as never }), left, '同内容同哈希');
});

test('笔记正文：base64 / base64+deflate 两种编码都能往返，HTML 不会被破坏', async () => {
  const payload = { host: { kind: 'item', libraryId: 1, itemKey: 'K1' }, records: { affiliation: { payload: { text: '<b>&"</b>' } } } };
  for (const deflate of [false, true]) {
    if (deflate && !supportsDeflate()) continue;
    const body = await encodeNoteBody(payload, deflate);
    assert.equal(body.encoding, deflate ? 'base64+deflate' : 'base64');
    const html = buildNoteHtml(body, 'hash-1');
    assert.match(html, new RegExp(`<h1>${NOTE_TITLE}</h1>`));
    const parsed = parseNoteHtml(html);
    assert.ok(parsed, '应能解析出数据段');
    assert.equal(parsed.schema, NOTE_SCHEMA);
    assert.equal(parsed.hash, 'hash-1');
    assert.deepEqual(await decodeNoteBody(parsed.encoding, parsed.text), payload);
  }
});

test('解析拒绝坏笔记：缺数据段、格式不符、编码不支持', () => {
  assert.equal(parseNoteHtml('<p>普通笔记</p>'), null);
  assert.equal(parseNoteHtml('<pre class="pe-data" data-format="other" data-schema="1" data-encoding="base64">AA==</pre>'), null);
  assert.equal(parseNoteHtml('<pre class="pe-data" data-format="paper-enricher-note" data-schema="1" data-encoding="gzip">AA==</pre>'), null);
  assert.equal(parseNoteHtml('<pre class="pe-data" data-format="paper-enricher-note" data-schema="x" data-encoding="base64">AA==</pre>'), null);
});

test('条目笔记数据：条目作用域存单值，引文与指标按各自键存映射', () => {
  const data = buildNoteData({
    host: { kind: 'item', libraryId: 1, itemKey: 'K1' },
    writtenAt: '2026-11-10T00:00:00.000Z',
    records: [
      item({ kind: 'affiliation' }),
      item({ kind: 'ai_note', payload: { variants: [] } }),
      item({ kind: 'citations', key: 'doi:10.1000/x|citations', payload: { format: 'doi-list-v1', doiList: [] } }),
      item({ kind: 'metrics', key: '2041-1723', payload: { journalKey: '2041-1723', metrics: [] } }),
    ],
  });
  assert.ok((data.records.affiliation as { payload: unknown }).payload);
  const citations = data.records.citations as Record<string, { payload: Record<string, unknown> }>;
  assert.equal(citations['doi:10.1000/x|citations']!.payload.format, 'doi-list-v1');
  assert.ok((data.records.metrics as Record<string, unknown>)['2041-1723']);
  assert.equal(data.hash, noteHash(data.host, data.records));

  const flat = flattenNoteData(data).map(entry => `${entry.kind}:${entry.key}`);
  assert.deepEqual(flat.sort(), [
    'affiliation:1/K1', 'ai_note:1/K1',
    'citations:doi:10.1000/x|citations', 'metrics:2041-1723',
  ]);
});

test('超长数据自动切段：每段都不超过上限，读回仍能完整还原', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'BIG', fields: { title: '大条目' } }] });
  const parent = await zotero.Items!.getByLibraryAndKeyAsync(1, 'BIG') as import('../../src/app/runtime.js').RuntimeItem;
  assert.ok(parent);
  const big = Array.from({ length: 9000 }, (_value, index) => `10.1000/doi-${index}`);
  const data = buildNoteData({
    host: { kind: 'item', libraryId: 1, itemKey: 'BIG' },
    writtenAt: 'now',
    records: [{
      kind: 'citations', key: 'doi:10.1000/big|citations', schemaVersion: '1.0.0', updatedAt: '2026-11-10T00:00:00.000Z',
      payload: { format: 'doi-list-v1', direction: 'citations', doiList: big },
    }],
  });
  const mirror = (await import('../../src/app/adapters/zotero-note-mirror.js')).createNoteMirror(zotero, { maxChars: 800 });
  const written = await mirror.write(parent, data, { writtenAt: 'now' });
  assert.equal(written.written, true);
  assert.match(written.reason, /（\d+ 段）$/, '超长数据应提示分段');

  const notes = (parent.getNotes?.() ?? []).map(id => zotero.Items!.get(id)).filter((note): note is import('../../src/app/runtime.js').RuntimeItem => Boolean(note));
  assert.ok(notes.length > 1, '应切成多条笔记');
  for (const note of notes) {
    const html = (note as { getNote?(): string }).getNote?.() ?? '';
    assert.ok(html.length <= 1_200, `单条笔记 ${html.length} 字符，超过上限`);
  }
  const restored = await mirror.read(parent);
  assert.ok(restored);
  const citations = restored.data.records.citations as unknown as Record<string, { payload: { doiList: string[] } }>;
  assert.deepEqual(citations['doi:10.1000/big|citations']!.payload.doiList, big, '拼接后应与原始数据一致');

  const again = await mirror.write(parent, data, { writtenAt: 'later' });
  assert.equal(again.written, false, '分段内容未变也不应重写');
});

test('数据变小后多余的段会被删除，只留一条笔记', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'SHRINK', fields: { title: '缩水条目' } }] });
  const parent = await zotero.Items!.getByLibraryAndKeyAsync(1, 'SHRINK') as import('../../src/app/runtime.js').RuntimeItem;
  const large = buildNoteData({
    host: { kind: 'item', libraryId: 1, itemKey: 'SHRINK' },
    writtenAt: 'now',
    records: [{
      kind: 'citations', key: 'doi:10.1000/x|citations', schemaVersion: '1.0.0', updatedAt: 'now',
      payload: { format: 'doi-list-v1', direction: 'citations', doiList: Array.from({ length: 400 }, (_v, i) => `10.1000/x-${i}`) },
    }],
  });
  const mirror = (await import('../../src/app/adapters/zotero-note-mirror.js')).createNoteMirror(zotero, { maxChars: 500 });
  await mirror.write(parent, large, { writtenAt: 'now' });
  assert.ok((parent.getNotes?.() ?? []).length > 1);

  const small = buildNoteData({
    host: { kind: 'item', libraryId: 1, itemKey: 'SHRINK' },
    writtenAt: 'now',
    records: [{
      kind: 'citations', key: 'doi:10.1000/x|citations', schemaVersion: '1.0.0', updatedAt: 'now',
      payload: { format: 'doi-list-v1', direction: 'citations', doiList: ['10.1000/one'] },
    }],
  });
  await mirror.write(parent, small, { writtenAt: 'now' });
  assert.equal((parent.getNotes?.() ?? []).length, 1, '多余的分段应被删除');
  const restored = await mirror.read(parent);
  const citations = restored!.data.records.citations as unknown as Record<string, { payload: { doiList: string[] } }>;
  assert.deepEqual(citations['doi:10.1000/x|citations']!.payload.doiList, ['10.1000/one']);
});

test('写入与读取：新建子笔记、内容不变不写、库级笔记独立不带父条目', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'K1', fields: { title: '示例' } }] });
  const parent = await zotero.Items!.getByLibraryAndKeyAsync(1, 'K1');
  assert.ok(parent);

  let now = 1_700_000_000_000;
  const mirror = (await import('../../src/app/adapters/zotero-note-mirror.js')).createNoteMirror(zotero);
  const data = buildNoteData({ host: { kind: 'item', libraryId: 1, itemKey: 'K1' }, writtenAt: 'a', records: [item()] });

  const created = await mirror.write(parent, data, { writtenAt: `t${now++}` });
  assert.equal(created.written, true);
  assert.match(created.reason, /新建/);
  const childIds = parent.getNotes?.() ?? [];
  assert.equal(childIds.length, 1, '父条目下应恰好一条镜像笔记');
  const note = zotero.Items!.get(childIds[0]!);
  assert.ok(note);
  assert.ok(note.getTags().some(entry => entry.tag === NOTE_TAG));

  const reread = await mirror.read(parent);
  assert.ok(reread, '应能读回镜像');
  assert.equal(reread.data.host.itemKey, 'K1');
  assert.ok(reread.data.records.affiliation);

  const unchanged = await mirror.write(parent, data, { writtenAt: `t${now++}` });
  assert.equal(unchanged.written, false, '内容未变不应重写');
  assert.equal((note as unknown as { saveCount: number }).saveCount, 1);

  const changed = await mirror.write(parent, buildNoteData({ host: { kind: 'library', libraryId: 1 }, writtenAt: 'b', records: [item()] }), { writtenAt: 'c' });
  assert.equal(changed.written, true);
  assert.equal(parent.getNotes?.().length, 1, '同一条目仍只有一条镜像笔记');

  const libraryNote = zotero.Item ? new zotero.Item('note') : null;
  assert.ok(libraryNote);
  libraryNote.setNote?.('见过');
  libraryNote.addTag(LIBRARY_NOTE_TAG);
  await libraryNote.saveTx();
  const scanned = await mirror.scan(1);
  assert.equal(scanned.length, 1, '扫描应能找到库级笔记（条目笔记被改写成库级宿主）');
  assert.equal(scanned[0]!.host.kind, 'library');
});

test('期刊信息按页拆分：每页一条标题写明范围的子笔记，读回合并全部记录', async () => {
  const zotero = createFakeZotero({ items: [] });
  const mirror = (await import('../../src/app/adapters/zotero-note-mirror.js')).createNoteMirror(zotero);
  const records = Array.from({ length: 250 }, (_value, index) => ({
    kind: 'metrics', key: `Journal ${String(index).padStart(3, '0')}`,
    schemaVersion: '1.0.0', updatedAt: '2026-11-10T00:00:00.000Z', payload: { journalKey: `J${index}` },
  }));
  const data = buildNoteData({ host: { kind: 'library', libraryId: 1 }, writtenAt: 'a', records });
  const written = await mirror.writeLibrary(1, data, { writtenAt: 'a', settings: { 'ui:batchSize': 5 } });
  assert.equal(written.written, true);

  type NoteItem = { getTags(): Array<{ tag: string }>; getNotes?(): number[]; getNote?(): string };
  const asNote = (id: number) => zotero.Items!.get(id) as unknown as NoteItem | false | undefined;
  const all = ((await zotero.Items!.getAll!(1, false, false, false)) ?? []).map(asNote);
  const host = all.find(entry => (entry ? entry.getTags().some(tag => tag.tag === LIBRARY_HOST_TAG) : false)) as NoteItem | undefined;
  assert.ok(host, '应有容器条目');
  const children = (host.getNotes?.() ?? []).map(asNote).filter((child): child is NoteItem => Boolean(child));
  const titles = children.map(child => /<h1>([^<]+)<\/h1>/.exec(child.getNote?.() ?? '')?.[1] ?? '').sort();
  assert.ok(titles.includes('UI 设置'), `设置笔记标题应明确：${titles.join(' / ')}`);
  assert.ok(titles.some(title => title.startsWith('期刊信息 第 1–30 条（共 250 条）')), `第一页标题：${titles.join(' / ')}`);
  assert.ok(titles.some(title => title.startsWith('期刊信息 第 31–60 条（共 250 条）')), `第二页标题：${titles.join(' / ')}`);
  assert.ok(titles.some(title => title.startsWith('期刊信息 第 241–250 条（共 250 条）')), `最后一页标题：${titles.join(' / ')}`);
  assert.ok(titles.every(title => !title.includes('(')), '每页 30 条时不应再切段');

  const back = await mirror.readLibrary(1);
  assert.ok(back);
  assert.equal(Object.keys(back.data.records.metrics as Record<string, unknown>).length, 250, '三页记录应能合并读回');
  assert.equal(back.data.settings?.['ui:batchSize'], 5);
});

test('Zotero 自带 gzip：压缩后段数大幅减少，读回仍完整', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'GZ', fields: { title: 'gzip 条目' } }] });
  const parent = await zotero.Items!.getByLibraryAndKeyAsync(1, 'GZ') as import('../../src/app/runtime.js').RuntimeItem;
  // 模拟 Zotero 的实现：gzip 返回“二进制字符串”，gunzip 接受它并返回 UTF-8 文本。
  const gzip = {
    async gzip(data: string) { return gzipSync(Buffer.from(data, 'utf8')).toString('latin1'); },
    async gunzip(data: string) { return gunzipSync(Buffer.from(data, 'latin1')).toString('utf8'); },
  };
  const doiList = Array.from({ length: 4000 }, (_v, i) => `10.1000/gz-${i}`);
  const data = buildNoteData({
    host: { kind: 'item', libraryId: 1, itemKey: 'GZ' },
    writtenAt: 'now',
    records: [{ kind: 'citations', key: 'doi:10.1000/gz|citations', schemaVersion: '1.0.0', updatedAt: 'now', payload: { format: 'doi-list-v1', direction: 'citations', doiList } }],
  });
  const { createNoteMirror: create } = await import('../../src/app/adapters/zotero-note-mirror.js');
  const packed = create(zotero, { gzip, maxChars: 12_000 });
  await packed.write(parent, data, { writtenAt: 'now' });
  const packedNotes = (parent.getNotes?.() ?? []).length;

  // 4000 条 DOI 的 JSON 约 100 KB：压缩后应能掉到 3 段以内。
  assert.ok(packedNotes <= 3, `压缩后仍有 ${packedNotes} 段`);
  const firstNote = zotero.Items!.get((parent.getNotes?.() ?? [])[0]!);
  assert.match((firstNote as { getNote?(): string }).getNote?.() ?? '', /data-encoding="base64\+gzip"/, '应使用 gzip 编码');

  const restored = await packed.read(parent);
  const citations = restored!.data.records.citations as unknown as Record<string, { payload: { doiList: string[] } }>;
  assert.deepEqual(citations['doi:10.1000/gz|citations']!.payload.doiList, doiList);
});
