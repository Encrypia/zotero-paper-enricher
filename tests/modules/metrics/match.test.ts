import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatIssnLoose, matchJournal } from '../../../src/modules/metrics/match.js';
import { journalQuery } from './fixtures.js';

describe('期刊匹配：只接受确定规则', () => {
  it('ISSN 一致：0.95，非不确定', () => {
    const outcome = matchJournal(journalQuery(), {
      issn: '1234-5679',
      issnL: null,
      title: '完全不同',
      aliases: [],
    });
    assert.equal(outcome.kind, 'matched');
    if (outcome.kind !== 'matched') return;
    assert.equal(outcome.match.evidence.matchedBy, 'issn');
    assert.equal(outcome.match.evidence.confidence, 0.95);
    assert.equal(outcome.match.uncertain, false);
  });

  it('ISSN-L 一致：0.90', () => {
    const outcome = matchJournal(journalQuery({ issn: null, issnL: '2041-1723' }), {
      issn: null,
      issnL: '2041-1723',
      title: null,
      aliases: [],
    });
    assert.equal(outcome.kind, 'matched');
    if (outcome.kind !== 'matched') return;
    assert.equal(outcome.match.evidence.matchedBy, 'issn_l');
    assert.equal(outcome.match.evidence.confidence, 0.9);
    assert.equal(outcome.match.uncertain, false);
  });

  it('刊名完全一致（忽略大小写与空白）：0.70 且不确定', () => {
    const outcome = matchJournal(journalQuery({ issn: null, issnL: null }), {
      issn: null,
      issnL: null,
      title: '  example   JOURNAL of testing ',
      aliases: [],
    });
    assert.equal(outcome.kind, 'matched');
    if (outcome.kind !== 'matched') return;
    assert.equal(outcome.match.evidence.matchedBy, 'title');
    assert.equal(outcome.match.evidence.confidence, 0.7);
    assert.equal(outcome.match.uncertain, true);
  });

  it('别名完全一致：0.70 且不确定', () => {
    const outcome = matchJournal(journalQuery({ issn: null, issnL: null, title: 'New Name' }), {
      issn: null,
      issnL: null,
      title: 'Old Name',
      aliases: ['New Name'],
    });
    assert.equal(outcome.kind, 'matched');
    if (outcome.kind !== 'matched') return;
    assert.equal(outcome.match.evidence.matchedBy, 'alias');
    assert.equal(outcome.match.uncertain, true);
  });

  it('同名但 ISSN 不同：拒绝（同名误配）', () => {
    const outcome = matchJournal(journalQuery({ issn: '0036-8075', issnL: null, title: 'Nature' }), {
      issn: '0028-0836',
      issnL: null,
      title: 'Nature',
      aliases: [],
    });
    assert.equal(outcome.kind, 'conflict');
  });

  it('近似/包含刊名不匹配', () => {
    const outcome = matchJournal(journalQuery({ issn: null, issnL: null, title: 'Nature Communication' }), {
      issn: null,
      issnL: null,
      title: 'Nature Communications',
      aliases: [],
    });
    assert.equal(outcome.kind, 'none');
  });

  it('标点归一化不算模糊匹配', () => {
    const outcome = matchJournal(journalQuery({ issn: null, issnL: null, title: 'J. Test.' }), {
      issn: null,
      issnL: null,
      title: 'J Test',
      aliases: [],
    });
    assert.equal(outcome.kind, 'matched');
    assert.equal(formatIssnLoose('12345679'), '1234-5679');
  });
});
