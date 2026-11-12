import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MIN_ABSTRACT_CHARACTERS } from '../../src/contracts/abstract.js';
import { createProviderError } from '../../src/contracts/errors.js';
import { describePlanForItem, planWrites } from '../../src/ui/write-plan.js';
import { createFieldSelection } from '../../src/ui/types.js';
import { abstractCandidate, metric, scanned } from './helpers.js';

const fields = createFieldSelection({ abstract: true, citations: true, metrics: true, fulltext: true });
const noFields = createFieldSelection({ abstract: false, citations: false, metrics: false, fulltext: false });

const citationsMissing = {
  status: 'success' as const,
  value: {
    statistics: {
      work: { item: null } as never,
      perSource: [],
      preferredSource: null,
      citingWorks: 3,
      referencedWorks: 0,
      coCitations: null,
      sharedReferences: null,
    },
    cachedCiting: false,
    cachedReferenced: false,
  },
  error: null,
  note: null,
};

describe('写入预览：只读扫描与写入分离', () => {
  it('计划包含摘要、引文与指标，并给出可读摘要', () => {
    const item = scanned({
      abstract: { status: 'success', value: abstractCandidate('摘要正文'.repeat(20)), error: null, note: null },
      citations: citationsMissing,
      metrics: { status: 'success', value: [metric('cas_major', 'Q1')], error: null, note: null },
    });
    const plan = planWrites([item], { fields });
    assert.equal(plan.writes.length, 3);
    assert.ok(plan.writes.some((write) => write.kind === 'abstract' && write.summary.includes('写入原文摘要')));
    assert.ok(plan.writes.some((write) => write.kind === 'citations'));
    assert.ok(plan.writes.some((write) => write.kind === 'metrics' && write.summary.includes('1 条指标')));
    assert.equal(plan.reviewKeys.length, 0);
  });

  it('已有摘要、已缓存引文与无指标都跳过并说明原因', () => {
    const item = scanned({
      existingAbstract: '原有摘要',
      abstract: { status: 'success', value: abstractCandidate(), error: null, note: null },
      citations: {
        status: 'success',
        value: { statistics: null, cachedCiting: true, cachedReferenced: true },
        error: null,
        note: null,
      },
      metrics: { status: 'success', value: [], error: null, note: null },
    });
    const plan = planWrites([item], { fields });
    assert.equal(plan.writes.length, 0);
    const reasons = plan.skipped.map((entry) => entry.reason);
    assert.ok(reasons.includes('已有摘要，不覆盖'));
    assert.ok(reasons.includes('所选方向引文来源已抓完，无需重复抓取'));
    assert.ok(reasons.includes('已查询，但没有指标数据'));
  });

  it('需要复核的摘要默认标记，确认后不再要求复核', () => {
    const item = scanned({
      abstract: { status: 'success', value: abstractCandidate('x'.repeat(80), true), error: null, note: null },
    });
    const first = planWrites([item], { fields });
    const reviewWrite = first.writes.find((write) => write.kind === 'abstract');
    assert.equal(reviewWrite?.requiresReview, true);
    assert.deepEqual(first.reviewKeys, [`${item.item.libraryId}/${item.item.itemKey}`]);
    assert.equal(reviewWrite?.key, `${item.item.libraryId}/${item.item.itemKey}`);

    const confirmed = planWrites([item], {
      fields,
      confirmedKeys: new Set([`${item.item.libraryId}/${item.item.itemKey}`]),
    });
    assert.equal(confirmed.writes.find((write) => write.kind === 'abstract')?.requiresReview, false);
    assert.equal(confirmed.reviewKeys.length, 0);
  });

  it('过短候选摘要不写入', () => {
    const short = 'x'.repeat(MIN_ABSTRACT_CHARACTERS - 1);
    const item = scanned({
      abstract: { status: 'success', value: abstractCandidate(short), error: null, note: null },
    });
    const plan = planWrites([item], { fields });
    assert.equal(plan.writes.length, 0);
    assert.match(plan.skipped[0]?.reason ?? '', /不足 40 字/);
  });

  it('抓取失败与已查询无数据是两种不同原因', () => {
    const failedItem = scanned({
      abstract: {
        status: 'failed',
        value: null,
        error: createProviderError({ status: 503, message: '服务不可用' }),
        note: null,
      },
    });
    const emptyItem = scanned({
      abstract: { status: 'not_found', value: null, error: null, note: '来源未收录' },
    });
    const failedPlan = planWrites([failedItem], { fields });
    const emptyPlan = planWrites([emptyItem], { fields });
    assert.equal(failedPlan.skipped[0]?.reason, '摘要抓取失败');
    assert.equal(emptyPlan.skipped[0]?.reason, '未找到原文摘要');
  });

  it('身份失败时不规划任何写入', () => {
    const item = scanned({
      identity: {
        status: 'failed',
        value: null,
        error: createProviderError({ message: 'DOI 冲突' }),
        note: null,
      },
      abstract: { status: 'success', value: abstractCandidate(), error: null, note: null },
    });
    const plan = planWrites([item], { fields });
    assert.equal(plan.writes.length, 0);
    assert.equal(plan.skipped[0]?.reason, '身份解析失败，未规划任何写入');
  });

  it('关闭字段后不再规划该字段，计划摘要为空时给出说明', () => {
    const item = scanned({
      abstract: { status: 'success', value: abstractCandidate(), error: null, note: null },
    });
    const plan = planWrites([item], { fields: noFields });
    assert.equal(plan.writes.length, 0);
    assert.equal(describePlanForItem(plan, `${item.item.libraryId}/${item.item.itemKey}`), '没有可执行的写入');
  });

  it('按条目汇总计划文本', () => {
    const item = scanned({
      abstract: { status: 'success', value: abstractCandidate(), error: null, note: null },
    });
    const plan = planWrites([item], { fields });
    const key = `${item.item.libraryId}/${item.item.itemKey}`;
    assert.match(describePlanForItem(plan, key), /写入原文摘要/);
  });
});

it('只勾了「参考文献」时，不再为另一个方向的「+」规划空写入',()=>{
 const row=scanned({citations:{status:'success',value:{statistics:null,cachedCiting:false,cachedReferenced:true},error:null,note:null}});
 row.stored.citationCounts.referenced=5;row.stored.citationPending={citing:true,referenced:false};row.stored.referenceOrderConfirmed=true;
 const selected=createFieldSelection({abstract:false,fulltext:false,metrics:false,affiliation:false,citations:true,columns:{referenced:true,citing:false}});
 const plan=planWrites([row],{fields:selected});
 assert.equal(plan.writes.length,0,'未勾选「被引」列时不该为它规划引文写入');
 assert.match(plan.skipped[0]?.reason??'',/已抓完/);
 // 勾上「被引」列就又要抓了：同一篇的「+」还在。
 const both=createFieldSelection({abstract:false,fulltext:false,metrics:false,affiliation:false,citations:true,columns:{referenced:true,citing:true}});
 assert.equal(planWrites([row],{fields:both}).writes.length,1);
});

it('抓完来源不等于完成排序：有PDF的*参考文献仍须进入执行计划',()=>{
 const row=scanned({localFulltext:true,citations:{status:'success',value:{statistics:null,cachedCiting:true,cachedReferenced:true},error:null,note:null}});
 row.stored.citationCounts.referenced=3;row.stored.referenceOrderConfirmed=false;
 const selected=createFieldSelection({abstract:false,fulltext:false,metrics:false,affiliation:false,citations:true,columns:{referenced:true,citing:false}});
 assert.equal(planWrites([row],{fields:selected}).writes.length,1);
 assert.equal(planWrites([{...row,localFulltext:false}],{fields:selected}).writes.length,0);
 assert.equal(planWrites([row],{fields:{...selected,columns:{referenced:false,citing:true}}}).writes.length,0);
});
