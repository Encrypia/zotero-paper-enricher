import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { canResumeFrom, isActivePhase, isTerminalPhase, LIFECYCLE_PHASES, phaseForOutcome, STOP_REASONS } from '../../src/contracts/state.js';
import { hasUsableValue, isTerminalStatus, OUTCOME_STATUSES } from '../../src/contracts/status.js';
import { EXCLUSIVE_MODES, type ExclusiveMode } from '../../src/core/exclusive.js';
import { toMermaid } from '../../src/core/fsm.js';
import { MODULE_MACHINE } from '../../src/core/registry.js';
import { SYNC_LIFECYCLE } from '../../src/app/cloud-sync.js';
import { NOTE_SYNC_LIFECYCLE } from '../../src/app/note-sync.js';
import { CST_PHASES } from '../../src/ui/cst-access.js';
import { AI_PHASE_LIFECYCLE } from '../../src/ui/ai-controller.js';
import { RECOMMEND_PHASE_LIFECYCLE } from '../../src/ui/recommend-controller.js';
import { ACTION_PHASES } from '../../src/ui/scan-state.js';

/**
 * 状态机文档与源码同源。
 *
 * `docs/state-machines.md` 由本测试从**源码里的转移表/词表**生成；
 * 普通测试会比对文件内容，源码改了而文档没更新就会失败（防止文档漂移）。
 * 更新方式（PowerShell）：
 *   $env:UPDATE_STATE_DOCS=1; node --test "dist-test/tests/core/state-docs.test.js"
 */

const DOC_PATH = join(process.cwd(), 'docs', 'state-machines.md');
const YES_NO = (value: boolean): string => (value ? '是' : '否');

const MODE_TEXT: Readonly<Record<ExclusiveMode, string>> = {
  share: '返回同一个进行中的 Promise',
  reject: '立即拒绝（`ExclusiveBusyError` 或自定义错误）',
  coalesce: '立即返回占位值，并通知调用方安排补跑',
};

function buildDocument(): string {
  const lines: string[] = [];
  lines.push('# 状态机与状态词汇（自动生成）', '');
  lines.push('> 本文件由 `tests/core/state-docs.test.ts` 从源码生成，**不要手改**。');
  lines.push('> 更新（PowerShell）：`$env:UPDATE_STATE_DOCS=1; node --test "dist-test/tests/core/state-docs.test.js"`');
  lines.push('> 普通测试会校验本文件与源码一致，源码改了而文档没更新会失败。', '');

  lines.push('## 1. 结果轴：`OutcomeStatus`', '');
  lines.push('| 值 | 终态 | 有可用结果 |', '| --- | --- | --- |');
  for (const status of OUTCOME_STATUSES) {
    lines.push(`| \`${status}\` | ${YES_NO(isTerminalStatus(status))} | ${YES_NO(hasUsableValue(status))} |`);
  }
  lines.push(
    '',
    '聚合规则见 `deriveOutcome()`（`src/contracts/state.ts`）：',
    'failed（若同时有可用结果则降级为 partial）> partial > success > cancelled > not_found > running > not_requested。',
    '',
  );

  lines.push('## 2. 停止原因与能否继续：`StopReason`', '');
  lines.push('| 原因 | 可继续 |', '| --- | --- |');
  for (const reason of STOP_REASONS) lines.push(`| \`${reason}\` | ${YES_NO(canResumeFrom(reason))} |`);
  lines.push('', '“可继续”由 `canResumeFrom()` 判定；界面只读它，不再按相位或文案各自推断。', '');

  lines.push('## 3. 流程相位：`LifecyclePhase`', '');
  lines.push('| 值 | 进行中 | 终态 |', '| --- | --- | --- |');
  for (const phase of LIFECYCLE_PHASES) {
    lines.push(`| \`${phase}\` | ${YES_NO(isActivePhase(phase))} | ${YES_NO(isTerminalPhase(phase))} |`);
  }
  lines.push('', '结果 → 相位（`phaseForOutcome()`）：', '');
  lines.push('| 结果 | 相位 |', '| --- | --- |');
  for (const status of OUTCOME_STATUSES) lines.push(`| \`${status}\` | \`${phaseForOutcome(status)}\` |`);
  lines.push('');

  lines.push('## 4. 云同步旧状态 → canonical：`SYNC_LIFECYCLE`', '');
  lines.push('云同步对外仍暴露兼容字段 `kind`，但 phase/outcome/reason 全部由这张表派生。', '');
  lines.push('| kind（兼容字段） | phase | outcome | reason | 可继续 |', '| --- | --- | --- | --- | --- |');
  for (const [kind, lifecycle] of Object.entries(SYNC_LIFECYCLE)) {
    lines.push(
      `| \`${kind}\` | \`${lifecycle.phase}\` | ${lifecycle.outcome === null ? '—' : `\`${lifecycle.outcome}\``} | ${
        lifecycle.reason === null ? '—' : `\`${lifecycle.reason}\``
      } | ${YES_NO(canResumeFrom(lifecycle.reason))} |`,
    );
  }
  lines.push('');

  lines.push('## 5. 机构下载相位：`CST_PHASES`', '');
  lines.push(`统一采用 canonical 相位：${CST_PHASES.map((phase) => `\`${phase}\``).join(' ')}（旧值 \`scanning\` → \`running\`、\`completed\` → \`done\`）。`, '');

  lines.push('## 6. 窗口展示相位 → canonical：AI / 推荐', '');
  lines.push('窗口保留 `previewing`/`ready` 这类**展示子态**，canonical 视图由映射表派生，避免两套状态语义打架。', '');
  lines.push('| AI 相位 | canonical |', '| --- | --- |');
  for (const [phase, lifecycle] of Object.entries(AI_PHASE_LIFECYCLE)) {
    lines.push(`| \`${phase}\` | \`${lifecycle}\` |`);
  }
  lines.push('', '`ready` 对应 `paused` + `awaiting_confirmation`（等用户确认发送，可继续）。', '');
  lines.push('| 推荐相位 | canonical |', '| --- | --- |');
  for (const [phase, lifecycle] of Object.entries(RECOMMEND_PHASE_LIFECYCLE)) {
    lines.push(`| \`${phase}\` | \`${lifecycle}\` |`);
  }
  lines.push('', '`ready` 表示“本批已完成、结果已显示”，对应 `done`；能否加载下一批由 `hasMore` 表达。', '');

  lines.push('| 笔记镜像相位 | canonical |', '| --- | --- |');
  for (const [phase, lifecycle] of Object.entries(NOTE_SYNC_LIFECYCLE)) {
    lines.push(`| \`${phase}\` | \`${lifecycle}\` |`);
  }
  lines.push('', '笔记镜像没有终态：推送是持续的增量过程，空闲即 `idle`、正在推送即 `running`。', '');

  lines.push('## 7. 模块生命周期：`module-lifecycle`', '');
  lines.push('```mermaid', toMermaid(MODULE_MACHINE, { title: 'module-lifecycle' }), '```', '');
  lines.push('| 起点 | 事件 | 终点 |', '| --- | --- | --- |');
  for (const state of MODULE_MACHINE.states) {
    const edges = (MODULE_MACHINE.transitions[state] ?? {}) as Record<string, string>;
    for (const [event, to] of Object.entries(edges)) {
      lines.push(`| \`${state}\` | \`${event}\` | \`${to}\` |`);
    }
  }
  lines.push('');

  lines.push('## 8. 补全窗口动作-相位守卫：`ACTION_PHASES`', '');
  lines.push('| 动作 | 允许的相位 |', '| --- | --- |');
  for (const [action, phases] of Object.entries(ACTION_PHASES) as Array<[string, readonly string[] | undefined]>) {
    lines.push(`| \`${action}\` | ${(phases ?? []).map((phase) => `\`${phase}\``).join(' ')} |`);
  }
  lines.push('', '未列出的动作不受相位限制（例如 `message`、`item_updated`、`fields_active`）。', '');

  lines.push('## 9. 单飞语义：`ExclusiveMode`', '');
  lines.push('| 模式 | 已有执行时的行为 |', '| --- | --- |');
  for (const mode of EXCLUSIVE_MODES) lines.push(`| \`${mode}\` | ${MODE_TEXT[mode]} |`);
  lines.push('');

  lines.push('## 10. 迁移现状（人工维护，不参与漂移校验）', '');
  lines.push('- 已用显式状态机/守卫表：模块生命周期（`src/core/registry.ts`）、补全窗口相位（`src/ui/scan-state.ts`）。');
  lines.push('- 已并入 canonical 词汇：云同步 `SyncStatus.kind`（派生字段，第 4 节）、机构下载 `CstPhase`（第 5 节）、AI/推荐窗口展示相位与笔记镜像相位（第 6 节）。');
  lines.push('- 尚未统一：无（下一轮候选是笔记布局/删除墓碑等数据格式变更，不属于词汇问题）。');
  lines.push('');
  return lines.join('\n');
}

test('状态机文档与源码一致', () => {
  const expected = buildDocument();
  if (process.env.UPDATE_STATE_DOCS === '1') {
    writeFileSync(DOC_PATH, expected, 'utf8');
    return;
  }
  assert.ok(existsSync(DOC_PATH), `缺少 ${DOC_PATH}；用 UPDATE_STATE_DOCS=1 生成`);
  const actual = readFileSync(DOC_PATH, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(actual, expected, '文档与源码不一致：用 UPDATE_STATE_DOCS=1 重新生成 docs/state-machines.md');
});
