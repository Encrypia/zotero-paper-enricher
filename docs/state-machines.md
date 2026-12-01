# 状态机与状态词汇（自动生成）

> 本文件由 `tests/core/state-docs.test.ts` 从源码生成，**不要手改**。
> 更新（PowerShell）：`$env:UPDATE_STATE_DOCS=1; node --test "dist-test/tests/core/state-docs.test.js"`
> 普通测试会校验本文件与源码一致，源码改了而文档没更新会失败。

## 1. 结果轴：`OutcomeStatus`

| 值 | 终态 | 有可用结果 |
| --- | --- | --- |
| `not_requested` | 否 | 否 |
| `running` | 否 | 否 |
| `success` | 是 | 是 |
| `partial` | 是 | 是 |
| `not_found` | 是 | 否 |
| `failed` | 是 | 否 |
| `cancelled` | 是 | 否 |

聚合规则见 `deriveOutcome()`（`src/contracts/state.ts`）：
failed（若同时有可用结果则降级为 partial）> partial > success > cancelled > not_found > running > not_requested。

## 2. 停止原因与能否继续：`StopReason`

| 原因 | 可继续 |
| --- | --- |
| `user_cancelled` | 否 |
| `process_restart` | 否 |
| `rate_limited` | 是 |
| `access_denied` | 是 |
| `no_material` | 否 |
| `awaiting_confirmation` | 是 |
| `conflict` | 是 |
| `stalled` | 是 |
| `network_error` | 是 |
| `unknown` | 否 |

“可继续”由 `canResumeFrom()` 判定；界面只读它，不再按相位或文案各自推断。

## 3. 流程相位：`LifecyclePhase`

| 值 | 进行中 | 终态 |
| --- | --- | --- |
| `idle` | 否 | 否 |
| `running` | 是 | 否 |
| `pausing` | 是 | 否 |
| `paused` | 是 | 否 |
| `stopping` | 是 | 否 |
| `stopped` | 否 | 是 |
| `done` | 否 | 是 |

结果 → 相位（`phaseForOutcome()`）：

| 结果 | 相位 |
| --- | --- |
| `not_requested` | `idle` |
| `running` | `running` |
| `success` | `done` |
| `partial` | `done` |
| `not_found` | `done` |
| `failed` | `stopped` |
| `cancelled` | `stopped` |

## 4. 云同步旧状态 → canonical：`SYNC_LIFECYCLE`

云同步对外仍暴露兼容字段 `kind`，但 phase/outcome/reason 全部由这张表派生。

| kind（兼容字段） | phase | outcome | reason | 可继续 |
| --- | --- | --- | --- | --- |
| `idle` | `idle` | — | — | 否 |
| `syncing` | `running` | — | — | 否 |
| `ok` | `done` | `success` | — | 否 |
| `error` | `stopped` | `failed` | `unknown` | 否 |
| `conflict` | `paused` | — | `conflict` | 是 |
| `empty` | `done` | `not_found` | `no_material` | 否 |
| `disabled` | `idle` | `not_requested` | — | 否 |

## 5. 机构下载相位：`CST_PHASES`

统一采用 canonical 相位：`idle` `running` `paused` `stopped` `done`（旧值 `scanning` → `running`、`completed` → `done`）。

## 6. 窗口展示相位 → canonical：AI / 推荐

窗口保留 `previewing`/`ready` 这类**展示子态**，canonical 视图由映射表派生，避免两套状态语义打架。

| AI 相位 | canonical |
| --- | --- |
| `idle` | `idle` |
| `previewing` | `running` |
| `ready` | `paused` |
| `running` | `running` |
| `completed` | `done` |
| `cancelled` | `stopped` |
| `failed` | `stopped` |

`ready` 对应 `paused` + `awaiting_confirmation`（等用户确认发送，可继续）。

| 推荐相位 | canonical |
| --- | --- |
| `idle` | `idle` |
| `running` | `running` |
| `ready` | `done` |
| `failed` | `stopped` |
| `cancelled` | `stopped` |

`ready` 表示“本批已完成、结果已显示”，对应 `done`；能否加载下一批由 `hasMore` 表达。

| 笔记镜像相位 | canonical |
| --- | --- |
| `idle` | `idle` |
| `running` | `running` |

笔记镜像没有终态：推送是持续的增量过程，空闲即 `idle`、正在推送即 `running`。

## 7. 模块生命周期：`module-lifecycle`

```mermaid
stateDiagram-v2
  %% module-lifecycle
  [*] --> registered
  registered --> starting: start
  starting --> started: started
  starting --> failed: failed
  started --> stopping: stop
  stopping --> stopped: stopped
  stopping --> failed: failed
  stopped --> starting: start
  failed --> starting: start
```

| 起点 | 事件 | 终点 |
| --- | --- | --- |
| `registered` | `start` | `starting` |
| `starting` | `started` | `started` |
| `starting` | `failed` | `failed` |
| `started` | `stop` | `stopping` |
| `stopping` | `stopped` | `stopped` |
| `stopping` | `failed` | `failed` |
| `stopped` | `start` | `starting` |
| `failed` | `start` | `starting` |

## 8. 补全窗口动作-相位守卫：`ACTION_PHASES`

| 动作 | 允许的相位 |
| --- | --- |
| `scan_started` | `idle` `paused` `completed` `cancelled` `failed` |
| `scan_progress` | `scanning` `cancelling` |
| `scan_succeeded` | `scanning` `cancelling` |
| `scan_failed` | `scanning` `cancelling` |
| `scan_cancelled` | `scanning` `cancelling` |
| `cancelling` | `scanning` `running` |
| `fill_started` | `idle` `paused` `completed` `cancelled` `failed` |
| `run_started` | `paused` |
| `run_progress` | `running` `cancelling` |
| `run_completed` | `running` `cancelling` |
| `run_cancelled` | `running` `cancelling` |
| `run_failed` | `running` `cancelling` |
| `citation_sources_paused` | `completed` `cancelled` |
| `reference_sort_started` | `idle` `paused` `completed` `cancelled` `failed` |
| `reference_sort_finished` | `scanning` |
| `local_loaded` | `idle` `failed` `cancelled` |
| `local_failed` | `idle` `scanning` `failed` |
| `scope_changed` | `idle` `paused` `completed` `cancelled` `failed` |
| `field_toggled` | `idle` `paused` `completed` `cancelled` `failed` |
| `options_reset` | `idle` `paused` `completed` `cancelled` `failed` |
| `retry_prepared` | `completed` `cancelled` `failed` |

未列出的动作不受相位限制（例如 `message`、`item_updated`、`fields_active`）。

## 9. 单飞语义：`ExclusiveMode`

| 模式 | 已有执行时的行为 |
| --- | --- |
| `share` | 返回同一个进行中的 Promise |
| `reject` | 立即拒绝（`ExclusiveBusyError` 或自定义错误） |
| `coalesce` | 立即返回占位值，并通知调用方安排补跑 |

## 10. 迁移现状（人工维护，不参与漂移校验）

- 已用显式状态机/守卫表：模块生命周期（`src/core/registry.ts`）、补全窗口相位（`src/ui/scan-state.ts`）。
- 已并入 canonical 词汇：云同步 `SyncStatus.kind`（派生字段，第 4 节）、机构下载 `CstPhase`（第 5 节）、AI/推荐窗口展示相位与笔记镜像相位（第 6 节）。
- 尚未统一：无（下一轮候选是笔记布局/删除墓碑等数据格式变更，不属于词汇问题）。
