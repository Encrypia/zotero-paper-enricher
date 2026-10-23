import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectFieldConflicts,
  METRICS_FORBIDDEN_ITEM_FIELDS,
  planMetricsMigration,
} from '../../../src/modules/metrics/conflicts.js';

describe('字段占用检测与迁移预览', () => {
  it('只提示 libraryCatalog / callNumber 占用，不提供写入动作', () => {
    const report = detectFieldConflicts([
      { itemKey: 'AAAA1111', libraryCatalog: 'Zotero IF', callNumber: null },
      { itemKey: 'BBBB2222', libraryCatalog: null, callNumber: 'QA1' },
    ]);
    assert.equal(report.conflicts.length, 2);
    assert.equal(report.writes.length, 0);
    assert.match(report.summary, /libraryCatalog/);
    assert.match(report.summary, /不会修改/);
    assert.deepEqual(METRICS_FORBIDDEN_ITEM_FIELDS, ['libraryCatalog', 'callNumber']);
    assert.ok(report.conflicts.every((conflict) => conflict.advice.includes('不')));
  });

  it('没有占用时给出明确结论', () => {
    const report = detectFieldConflicts([{ itemKey: 'AAAA1111', libraryCatalog: null, callNumber: null }]);
    assert.equal(report.conflicts.length, 0);
    assert.match(report.summary, /未检测到/);
  });

  it('迁移计划只做预览，不停用插件、不写条目字段', () => {
    const plan = planMetricsMigration({
      detectedOwners: ['Zotero IF', 'Style'],
      localTableRowCount: 12,
      existingRecords: [
        { system: 'jif', metricYear: 2022 },
        { system: 'jif', metricYear: 2023 },
        { system: 'jcr_quartile', metricYear: null },
      ],
    });
    assert.equal(plan.autoDisableOtherPlugins, false);
    assert.equal(plan.writesItemFields, false);
    assert.equal(plan.writesLibraryCatalog, false);
    assert.equal(plan.writesCallNumber, false);
    assert.equal(plan.requiresUserConfirmation, true);
    assert.ok(plan.preview.some((line) => line.includes('保留最新年份 2023')));
    assert.ok(plan.preview.some((line) => line.includes('12 条记录')));
    assert.ok(plan.steps.some((line) => line.includes('不确定')));
  });

  it('空的迁移输入也能给出可读计划', () => {
    const plan = planMetricsMigration();
    assert.ok(plan.preview.length >= 1);
    assert.match(plan.preview[0] ?? '', /没有可迁移/);
  });
});
