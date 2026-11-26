// 测试：Zotero 原生条目结构规范化（作者二选一、字段过滤、空值丢弃）。

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeNewItem, normalizeCreators, normalizeCreator } from '../../src/app/adapters/zotero-item-normalize.js';

test('作者只能是 name 或 firstName/lastName，且不保留 null 键', () => {
  assert.deepEqual(normalizeCreator({ creatorType: 'author', name: 'Sun', firstName: null as never, lastName: null as never }), {
    creatorType: 'author',
    name: 'Sun',
  });
  assert.deepEqual(normalizeCreator({ creatorType: 'author', firstName: 'Pengbin', lastName: 'Liu', name: null as never }), {
    creatorType: 'author',
    firstName: 'Pengbin',
    lastName: 'Liu',
  });
  assert.equal(normalizeCreator({ creatorType: 'author', firstName: '', lastName: '', name: '' }), null);
  assert.deepEqual(normalizeCreators([{ name: 'A', creatorType: 'author' }, { firstName: 'B', lastName: 'C', creatorType: 'author' }, {}]), [
    { creatorType: 'author', name: 'A' },
    { creatorType: 'author', firstName: 'B', lastName: 'C' },
  ]);
});

test('新建条目字段按 itemType 过滤、空值丢弃、文本压缩空白', () => {
  const zotero = {
    ItemFields: {
      isValidForType: (field: string, itemType: string) =>
        itemType === 'journalArticle' ? ['title', 'DOI', 'publicationTitle'].includes(field) : true,
    },
  };
  const normalized = normalizeNewItem(zotero as never, {
    libraryId: 1,
    itemType: 'journalArticle',
    fields: {
      title: '  A   paper ',
      DOI: '10.1000/x',
      publicationTitle: 'Journal',
      ISBN: 'should-be-dropped',
      abstractNote: '   ',
    },
    creators: [{ creatorType: 'author', firstName: 'Pengbin', lastName: 'Liu', name: null }],
    tags: [' tag ', ''],
    collections: ['ABC123'],
  });

  assert.deepEqual(normalized.fields, {
    title: 'A paper',
    DOI: '10.1000/x',
    publicationTitle: 'Journal',
  });
  assert.deepEqual(normalized.creators, [{ creatorType: 'author', firstName: 'Pengbin', lastName: 'Liu' }]);
  assert.deepEqual(normalized.tags, ['tag']);
  assert.deepEqual(normalized.collections, ['ABC123']);
});

test('缺失 itemType 时回退 journalArticle；没有 ItemFields 时不过滤字段', () => {
  const normalized = normalizeNewItem(null, {
    libraryId: 1,
    itemType: '' as never,
    fields: { title: 'T', customField: 'X' },
    creators: [],
  });
  assert.equal(normalized.itemType, 'journalArticle');
  assert.deepEqual(normalized.fields, { title: 'T', customField: 'X' });
});
