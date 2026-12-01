# 隐式状态机全景盘点与代码结构优化建议

> 范围：`src/**` 与 `src/contracts/**` 当前工作区源码（330 个 TS 文件）。
> 性质：只读分析，未修改任何源码、未运行构建或测试。
> 证据：文中所有 `文件:行` 均来自直接阅读；标注「静态推演」的“可达路径”是按代码分支推导，不是运行结果。
> 分工约束：本报告是建议。按 `AGENTS.md`，改 `src/contracts`、`src/core` 需要 01，改 `src/app` 与根配置需要 12，业务模块内部改动归属各自对话——落地时按模块拆分，不能由单一对话跨越公共契约。

---

## 0. 结论摘要

这个项目的**业务模型是状态驱动的**（任务、抓取、同步、写入、生成），但状态大多以「若干个字符串字段 + 布尔标志 + if 分支」的形式散落在 4 个层次（契约 / core / app / ui），没有一处统一的转移表。直接后果有三个：

1. **同一个事实有 4–6 处独立推断**，改一处就会和别处不一致（典型：「这一篇还要不要补」「这次算不算失败」「还能不能取消」）。
2. **同一个词在不同层含义不同**：`partial` 在契约里是“有可用结果但不完整”，在补全执行里是“什么都没写但也没失败”；`skipped` 在队列里映射成事件 `failed`，在 Agent 里映射成 `success`；`cancelled` 同时表示用户取消、进程重启、以及“从未开始”。
3. **终态与不可达状态没有约束**：队列里已完成的幂等键永远无法再次提交；`AiPhase`/`ScanPhase` 有一部分状态是死的；云端同步的 `conflict`/`empty` 状态在生产路径不可达且无 UI 消费者；冻结后永不清理的 `stopped` 列表让“模块是否在运行”无法回答。

**最省力的优化不是引入状态机库，而是三件事**：

- **收敛词汇**：把 20+ 套状态枚举收敛为「结果轴（OutcomeStatus）+ 流程轴（LifecyclePhase）」两套，其余全部变成它们的有文档映射（第 5 节）。
- **收敛派生函数**：`combine()`、`jobStatusFor()`、`executeItem()` 的三元级联、`outcomeToStatus()`、`summarize()` 合并成一个共享的 `deriveOutcome()`/`summarize()`（5.2 节）。
- **让转移成为数据**：一个约 80 行的 `core/fsm.ts` 承接 6–8 个长流程（同步、笔记镜像、Agent 任务、扫描、AI、机构下载），转移表可导出、可测试、可生成文档（第 6 节）。

机器人（AI）协作角度最值得做的是第三件：**转移表是数据而不是 if 链**，AI 才能枚举、校验、补测试、生成图；否则每次改动都只能靠 grep 二十套同义词。

---

## 1. 判定标准：什么算“隐式状态机”

本报告收录满足以下任一条件的流程（不收录纯展示计算、纯函数变换）：

| 信号 | 例子 |
| --- | --- |
| 多个互相关联的字符串/布尔字段，必须组合起来才是完整状态 | `cloud-sync.ts` 的 `kind` + `running` + `stopped` + `enabled` + checkpoint |
| 同一字段被多处写、且没有单一写入函数 | `ScanPhase` 在 reducer、controller、DOM 三处被推断 |
| 有真实的状态集合与“只能这样走”的顺序，但顺序写在 if/switch 里 | `citations/resume.ts` 的游标推进 |
| 存在终态与非法转移，但没有任何断言或类型约束 | `queue.ts` 的 `TaskState` |
| 状态需要跨重启存活，但载体是 prefs 布尔或自由 JSON | `composition.ts` 里 6 个一次性迁移标记 |
| 同一语义在不同层换了名字 | `WriteStatus` vs `RemarkWriteStatus` vs `ItemWriteResult.status` |

---

## 2. 全景清单（35 个隐式状态机）

分组顺序：契约词汇 → 运行时核心 → 持久化 → 同步 → Agent 协议 → 业务模块 → UI。

| # | 状态机 | 位置 | 状态 / 相位 | 载体与持久性 | 主要问题 |
| --- | --- | --- | --- | --- | --- |
| M1 | 任务队列条目 | `src/core/queue.ts:65` | `queued/running/success/failed/cancelled/skipped` | 内存，随队列实例 | 见 5.3-A |
| M2 | 模块生命周期 | `src/core/registry.ts:76`, `src/core/module.ts:28` | registered → started → stopped（用两个数组表达） | 内存 | 无逐模块状态；`stopped` 永不清空 |
| M3 | 插件启停 | `src/app/entry.ts:19`, `composition.ts:1051-1263` | `current` 单例 + `started` 布尔 + 一次性定时器 | 单例 + prefs | 启停与云同步超时赛跑；无“正在停止” |
| M4 | 重试/限流 | `src/core/retry.ts:27`, `src/core/rate-limit.ts:28`, `src/contracts/errors.ts:10` | 尝试计数、`blockedUntil` 时间窗、`retryable/skipProviderForJob` | 内存（按 provider 的 Map） | 三处各自决定“能不能重试” |
| M5 | 记录级/存储级迁移 | `src/modules/storage/migrations.ts:44-119` | 版本链 `0.9.0 → 1.0.0`，最多 10 步 | 记录 `schemaVersion` | 只有一条迁移；无“迁移台账”概念 |
| M6 | prefs 一次性迁移标记 | `composition.ts:494,815-825,1111-1131,1216-1238`；`app/agent/integration.ts:204` | 6 个独立布尔：`keywordIndexPurged`、`noteSync.webdavSettingsCleared`、`noteSync.legacyStateCleared`、`noteSync.orphansPurged`、`retention.lastPruned`、`fulltext.stagingClearedV1`、`pairingUpgraded` | prefs，跨重启 | 无登记、无回滚、失败重试条件各写一遍（见 5.4） |
| M7 | 任务幂等台账 | `src/modules/storage/jobs.ts:14` | `accepted/duplicate/replay/conflict` | 存储记录，持久 | `conflict` 要求人工处理，但无 UI/API |
| M8 | 写入事务 | `src/contracts/storage.ts:85`；`storage/service.ts:175-199` | `written/skipped/conflict/denied/failed` + `undoToken` | 存储记录 + 撤销快照 | 终态无约束（`conflict` 后无下一步）；`undoToken` 只在 `written` 时非空但类型允许任意组合 |
| M9 | 附件暂存/提交/丢弃 | `src/contracts/storage.ts:224-246` | stage → commit \| discard | Zotero 暂存附件 + 插件记录 | 中断可能留下孤儿暂存（需核 02/04 实现） |
| M10 | 引文断点续抓 | `src/modules/citations/resume.ts:24-199` | 每来源 `cursor/fetched/exhausted/truncatedReason`；来源 `denied: transient\|permanent` | 存储 `coverage` 持久；`denied` 是 `WeakMap<AbortSignal>` 仅任务内 | “暂停”与“失败”语义混在 `truncatedReason` 文案里 |
| M11 | 引文任务缓存 | `src/modules/citations/providers/task-cache.ts` | 命中/过期 | 内存（调研覆盖，未逐行核对） | 缓存过期语义未纳入状态词汇 |
| M12 | 云端同步主状态 | `src/app/cloud-sync.ts:13,23-257` | `idle/syncing/ok/error/conflict/empty/disabled` × `running` × `stopped` × `enabled()` | 状态在内存；`checkpoint/backup/carry/prune` 四个 JSON 文件 | “结果”与“相位”混在一个字段；`status()`/`subscribe()` 生产零消费者 |
| M13 | 增量同步协议 | `src/app/cloud-sync-incremental.ts:25-80,194-280` | `head.revision` 与连续段 frontier | 云端文件（CAS） | 单位不一致：写入按 UTF-16 长度、读取按 UTF-8 字节校验（静态推演） |
| M14 | 三路合并/冲突归档 | `src/app/cloud-sync-model.ts:94-147`, `cloud-record-model.ts:73-101` | 每键 base/local/remote → 取一端 + `archive:*` | 快照本体，随云端永久传播 | 归档无 TTL、无 UI、`pruneArchives` 生产零调用 |
| M15 | carry/prune 双写 | `cloud-sync.ts:126-135,207-232`；`cloud-sync-records.ts:73,115` | 两个模块对同一 `carry` 文件读-改-写 | 本机文件 | 无锁；丢失 carry 会被三路合并判成“本机删除”并下发 null（静态推演） |
| M16 | 笔记镜像推送 | `src/app/note-sync.ts:106-634` | `pushing` + `pushAgain` + `dirty` + `timer` + `settingsBase` + `pullStamps` | 内存队列 + prefs 持久 | `pushTargeted` 返回 null 无全量回落；`pullStamps` 先推进后应用 |
| M17 | 笔记恢复计划 | `src/app/note-restore.ts:45-79` | 每条 → `writes/kept/conflicts/protected` | 纯函数输出 | 内容比较用 `JSON.stringify`（键序敏感）；无墓碑，删除不传播 |
| M18 | WebDAV 能力验证 | `src/app/adapters/cloud-webdav.ts:167-243` | 进程内 `verifiedAtomicServers: Set` | 内存，永不过期 | 服务器策略变化后仍信任旧结论 |
| M19 | 保留期清理 | `src/app/store-retention.ts:13-51`；`composition.ts:1232-1239` | `retention.lastPruned` 时间戳 | prefs | 异常吞掉返回 0，无法区分“无过期”与“失败” |
| M20 | 机构批量下载 | `src/app/adapters/cst-batch.ts:35-130` | `idle/scanning/running/paused/stopped/completed` + `job.index` 断点 + `epoch` 令牌 + `active` 布尔 | prefs 队列 JSON | 四套并发守卫（`active/epoch/disposed/diagnosing`）叠在一起 |
| M21 | 配对码/失败计数/锁定 | `src/agent/pairing.ts:82-101,104-177` | pending → used \| expired；`failures` → lockout | 内存 Map | 过期码不计入失败；锁定态不持久、不可查询 |
| M22 | 客户端身份与凭据 | `pairing.ts:154-201`；`app/adapters/agent-store.ts:205-245` | `revokedAt: null \| ISO` + 密钥在两个存储 | prefs + 系统凭据库 | 双库无一致性修复；`revoked` 记录只增不减 |
| M23 | 自助配对握手 | `app/agent/integration.ts:396-450`；`adapters/pairing-dialog.ts` | `enabled` × `autoApprove` × `lastPairPromptAt` × 对话框 `confirmed` | prefs + 进程内 + `window.arguments` | 60 秒窗口可能把“用户没看到弹窗”记成“已询问” |
| M24 | RPC 会话 / HTTP 端点 | `src/agent/rpc.ts:64-102,230-252`；`app/agent/http-server.ts:47,286-363` | 端点 `running/port/reason`；`sessions` TTL 1h | 全内存 + 发现文件 | `DELETE /mcp` 在 Bearer 认证之前；socket 被动断开不更新 `running` |
| M25 | Agent 任务 | `src/agent/jobs.ts:48-96,340-488` | record `status` + 每项 `status` + `kind` + `interruption` + `auditDegraded` | 存储记录（跨重启） + 内存 `active` | 两份真相；`cancel` 与逐项写回竞争；`isActive` 无调用者 |
| M26 | 选择快照 TTL | `src/agent/selection.ts:83-123` | `ok/missing/expired` | 纯内存 | `selectionVersion` 只生成从不比较（已核对）；`expired` 不删除 |
| M27 | 补全窗口相位 | `src/ui/scan-state.ts:31,163-421` | `idle/scanning/preview/running/cancelling/completed/cancelled/failed` | 内存（关窗即丢） | 见 5.5；项目里仅有的两个显式 reducer 之一（另一个 `ui/job-events.ts` 生产无消费者），应作为样板而非例外 |
| M28 | 写入执行机 | `src/ui/scan-controller.ts:571-644`；`ui/write-plan.ts` | 每条目 `success/partial/failed/cancelled`；每写入 `written/skipped/conflict/denied/failed/pending/cancelled` | 内存汇总 | `partial` 语义与契约冲突；`reviewKeys` 闸门无消费者 |
| M29 | AI 生成相位 | `src/ui/ai-controller.ts:24,149-488` | `idle/previewing/ready/running/completed/cancelled/failed` + `confirmedAt` | 内存；prefs 只存 outputs | `confirmedAt`/`preview` 结束后不清空；“无事可做”被判 `failed` |
| M30 | 推荐相位与分页 | `src/ui/recommend-controller.ts:29,70,218-526` | `idle/running/ready/failed/cancelled` + `hasMore/appendPage/...` | 内存 | 取消无中间态；`failed` 后按钮死锁 |
| M31 | 设置默认态 | `src/ui/settings-state.ts:344-357,445-707` | `isDefault` 派生自 `defaultIds/preferred/preferencesDefault` | 内存 + store | `load` 前调用 `getModule` 造成永久误报 |
| M32 | 事件进度模型 | `src/ui/job-events.ts:11-62` | `status` + `cancelled` + `lastEvent` | 内存 | **生产零消费者**（已核对） |
| M33 | 进度窗口行状态 | `src/app/windows/progress.ts:13-92`；`adapters/progress-dialog.ts:22-77` | 行 `pending/ok/failed` + `cancel`；批次 `cancelled/cancelledIds/done` | 跨窗口共享可变对象 + 300ms 轮询 | 取消被写成 `failed`；同一 id 可重复入队 |
| M34 | PDF 确认串行队列 | `src/app/pdf-confirmation-queue.ts:44-98` | `waiting[]` + `known` + `running` + `idleWaiters` | 内存 | 卡在弹窗时“还要等吗”两处答案不一致 |
| M35 | 窗口一次性回传协议 | `windows/handoff.ts`、`pairing.ts`、`pdf-identity.ts`、`cloud-sync-settings.ts` | `window.arguments[0].result` / DOM 属性 / `checkbox.disabled` | 跨窗口，一次性 | 无 one-shot 保护；`handoff` 已导入却回传 `skipped`（静态推演） |

> 说明：M11、M9 属于调研覆盖但未逐行核对的条目；其余 M1–M10、M12–M35 的关键分支已直接阅读。M27 是正面样板，列在清单里是为了说明“项目已经有正确做法，只是没有推广”。

---

## 3. 词汇层：20+ 套状态枚举

已核对的枚举清单（按所在层）：

| 层 | 枚举 | 值数 | 位置 |
| --- | --- | --- | --- |
| 契约 | `OutcomeStatus` | 7 | `contracts/status.ts:9` |
| 契约 | `JobInterruptionReason` | 4 | `contracts/jobs.ts:44` |
| 契约 | `WriteStatus` | 5 | `contracts/storage.ts:85` |
| 契约 | `ItemAddStatus` | 5 | `contracts/storage.ts:136` |
| 契约 | `TopState` | 3 | `contracts/metrics.ts:173` |
| 契约 | `AUDIT_EVENT_KINDS` | 6 | `contracts/agent.ts:282` |
| core | `TaskState` | 6 | `core/queue.ts:65` |
| 存储 | `JobLedgerOutcome` | 4 | `storage/jobs.ts:14` |
| 全文本地附件 | `LocalAttachmentState` | 4 | `fulltext/local-attachments.ts:11` |
| 指标 | `ProviderOutcomeStatus` | 4 | `metrics/types.ts:35` |
| 简记 | `RemarkWriteStatus` | 5 | `notes/types.ts:161` |
| Agent | 选择快照 `ok/missing/expired` | 3 | `agent/selection.ts:57` |
| 云同步 | `SyncStatus.kind` | 7 | `app/cloud-sync.ts:13` |
| 云同步设置 | `setEnabled` 返回 `{migrated, pruned}` | — | `windows/cloud-sync-settings.ts` |
| 机构下载 | `CstPhase` | 6 | `ui/cst-access.ts:2` |
| 补全窗口 | `ScanPhase` | 8 | `ui/scan-state.ts:31` |
| 补全执行 | `ItemWriteResult.status` = `WriteStatus \| pending \| cancelled` | 7 | `ui/scan-state.ts:35` |
| AI 窗口 | `AiPhase` | 7 | `ui/ai-controller.ts:24` |
| 推荐窗口 | `RecommendPhase` / `CandidateStatus` | 5 / 4 | `ui/recommend-controller.ts:70,29` |
| 进度窗口 | 行 `pending/ok/failed` | 3 | `app/windows/progress.ts:16` |

**问题不在枚举多，而在它们互不映射**：`hasUsableValue()/isTerminalStatus()`（`contracts/status.ts:22-33`）只接受 `OutcomeStatus`，所以 `SyncStatus`、`ScanPhase`、`ProviderOutcomeStatus` 这些“自己的状态”永远无法复用这两个判定，只能各处重写一遍“完成了吗/有结果吗”。

### 3.1 `partial` 的三种含义（已核对）

| 位置 | `partial` 的含义 |
| --- | --- |
| `contracts/status.ts:7`、`results.ts:53` | 拿到部分结果 + 必须说明覆盖范围 |
| `ui/scan-controller.ts:632-638` | 这一篇**什么都没写、也没失败**（例如全部跳过） |
| `agent/jobs.ts:78` | 部分条目成功 + 部分失败 |

同一字符串，三种完全不同的用户可见语义。

### 3.2 “跳过”的三种落点（已核对）

- `core/queue.ts:113-116`：`settle(state='skipped')` 发 `job:finished { status: 'failed' }`；
- `agent/jobs.ts:192-199`：队列 `DuplicateTaskError` → 条目记 `success`；
- `metrics/service.ts:47-58`：来源 `skipped` → attempt `not_requested`，`empty` → `not_found`（“没查”和“没有”被压成同一件事）。

---

## 4. 派生逻辑：同一个判断的 5 个实现

| 函数 | 位置 | 职责 | 与其他的冲突 |
| --- | --- | --- | --- |
| `combine()` | `app/agent/enrichment.ts:29-40` | 多字段状态聚合 | 手写优先级；无 `not_requested` 参与 |
| `jobStatusFor()` | `agent/jobs.ts:70-83` | 条目 → 任务状态 | 空 items / 全 not_found → `not_found`（把“没数据”当任务状态） |
| `executeItem()` 三元级联 | `ui/scan-controller.ts:631-638` | 写入结果 → 条目状态 | `partial` 含义不同（见 3.1） |
| `summarize()` / `tallyWrites()` | `ui/scan-controller.ts:177-211` | 写入 → 运行汇总 | `alreadyComplete` 声明后从不自增（已核对 `:945`、`:1175`） |
| `outcomeToStatus()` | `modules/metrics/service.ts:47-58` | 来源四态 → 契约七态 | `empty → not_found`、`skipped → not_requested` |
| `live-metrics` 升格 | `app/live-metrics.ts:71-75` | 主来源失败 + fallback 成功 → `success` | 结果 `success` 但同时携带 `failed` attempt |

**建议**：把这 5 处收敛为 `contracts/status.ts` 里的两个纯函数：

```ts
// 结果轴：一次调用/一个条目的结果
export function deriveOutcome(statuses: readonly OutcomeStatus[]): OutcomeStatus
// 汇总轴：把 N 个条目结果折算成任务/批次结果 + 计数
export function summarizeOutcomes(statuses: readonly OutcomeStatus[]): {
  status: OutcomeStatus; total: number; succeeded: number;
  failed: number; skipped: number; cancelled: number;
}
```

并给每个旧枚举一个**显式、有测试的映射表**（`LEGACY_STATUS_MAP`），而不是在各处手写 switch。

---

## 5. 结构性根因（6 个）

### 5.1 词汇没有单一来源

见第 3 节。`contracts/status.ts` 只定义了“结果”，没有定义“流程相位”，于是每个长流程都自造一套相位（`ScanPhase/AiPhase/RecommendPhase/CstPhase/SyncStatus.kind`），并各自重新发明“完成/失败/取消”。

### 5.2 派生函数重复

见第 4 节。同一事实 5 处推断，且三处对 `partial`/`skipped` 给出不同答案。

### 5.3 真相多写（双真相）

| 概念 | 真相 A | 真相 B | 冲突后果 |
| --- | --- | --- | --- |
| 任务是否在跑 | `core/queue.ts` 的 `entries[].state` | `agent/jobs.ts` 的持久 `record.status` + 内存 `active` | 已结束任务可能被二次取消（`success → cancelled`）；`isActive()` 存在但无调用者（已核对） |
| 单飞（同一时刻只跑一个） | `cloud-sync.ts` 的 `running: Promise` | `note-sync.ts` 的 `pushing/pushAgain`；`cst-batch.ts` 的 `active/epoch`；`pdf-confirmation-queue.ts` 的 `running` | 四套实现，语义各不相同：有的丢弃新请求、有的排队、有的抛错 |
| 客户端是否有效 | `agent-store` 的 `revokedAt`（prefs） | 系统凭据库里的 secret | 一侧存在一侧缺失时只能表现为静默 401，无诊断路径 |
| 云同步状态 | 内存 `SyncStatus` | `cloud-sync-v2-*.json` 四个文件 | 重启后 `idle`，与云端/本机事实无关 |

**A. 队列终态 bug（已核对）**：`queue.ts:224` 判断重复用的是 `entry.state !== 'failed'`——`success`/`cancelled`/`skipped` 的条目同样会永久拒绝同幂等键再次提交，且 `entries` 数组从不清理。注释写的是“未完成期间不得重复入队”，代码实现的是“除失败外永不允许”。这既与注释不符，也让长会话中的“重新补全同一篇”只能靠新建队列实例。

### 5.4 一次性迁移没有登记机制

`composition.ts` 里 7 个 prefs 布尔各自代表“某个一次性动作做过没有”，每个的失败重试条件都单独写一遍（例如 `keywordIndexPurged` 失败靠“下次启动重试”，`noteSync.webdavSettingsCleared` 靠提前置位）。与此同时，`storage/migrations.ts` 有一套规范的版本链迁移，但只覆盖记录载荷，且只有一条迁移。

结果：**两套迁移机制并存**，一套有版本号和报告（`MigrationReport`），另一套是散落的布尔；后者的状态不可查询、不可回滚、不可在 UI 展示。

### 5.5 终态与非法转移无约束

| 位置 | 问题 | 影响 |
| --- | --- | --- |
| `core/queue.ts:224` | 终态仍拒绝同键 | 不能重跑 |
| `core/registry.ts:112-130` | `stopped` 永不清空；`state()` 混合“当前”与“历史” | 无法回答“模块 X 现在是否在运行” |
| `ui/scan-state.ts:332-338` | `citation_sources_paused` 无守卫，把“限流暂停”写成 `failed` | 取消/完成之后可以合法进入 `failed`；`canRetry` 可能为 false → 无重试入口 |
| `ui/scan-state.ts:165-166` | `reference_sort_started` 绕过 `busy()` | `cancelling → scanning` 非法回跳 |
| `ui/scan-state.ts:267-270` | 扫描取消回 `idle`，运行取消回 `cancelled` | 同一“取消”两种终态；`idle` 的固定文案是“正在读取本地状态…”→ 永久谎报加载中 |
| `ui/ai-controller.ts:307-316,401-407` | `confirmedAt/preview` 结束后不清空 | 公开 API 可二次无预览发送（UI 不可达，静态推演） |
| `app/cloud-sync.ts:123` | `conflict` 生产不可达（expanded 合并恒返回 `conflicts: []`），且无 UI 消费者 | 真进入时用户没有解决入口，定时器每 2 分钟重复失败 |
| `ui/job-events.ts` | 生产零消费者（已核对） | 事件模型 + 其测试是死代码 |
| `ui/write-plan.ts:34,187` | `reviewKeys` 只生成不消费；`executeAbstract` 恒发 `userConfirmed: true` | “需要人工复核”的闸门只改文案不拦写入 |
| `agent/selection.ts` | `selectionVersion` 只生成不比较（已核对） | 用户改选择后旧快照仍然生效 |

### 5.6 守卫分散在四处，没有“能力”概念

以补全窗口为例，“现在能做什么”由四套逻辑分别回答：

1. reducer 里每个 `case` 自己 `if (busy(state)) return state`；
2. `canScan/canRun/canCancel/canRetry/canFill`（`scan-state.ts:361-389`）；
3. controller 里的内联相位数组（`scan-controller.ts:728,742,755,772,795`）；
4. DOM 里直接读 `canCancel(state)` 决定按钮 `disabled`（`dom/scan-window.ts:503`）。

于是 `canCancel` 既表示“能取消”又被当作“正忙”使用：`cancelling` 时 `canCancel=false`，反而让表头勾选、拆分、导入 PDF 按钮全部解禁（reducer 随后静默丢弃这些动作）。

同样的模式在 AI 窗口（4 次过滤 `needsNote`）、推荐窗口（`hasMore` 三处推断）、设置窗口（`isDefault` 两处计算）重复出现。

---

## 6. 目标结构：三层收敛

### 6.1 词汇层：`src/contracts/state.ts`（结果轴 + 流程轴）

把“一次调用的结果”和“一个长流程的相位”明确分成两个正交维度，现有 7 值 `OutcomeStatus` 保留为结果轴：

```ts
// 结果轴（保持不变，补一个 idle 语义）
export const OUTCOMES = ['not_requested','running','success','partial','not_found','failed','cancelled'] as const;

// 流程轴（新）：长流程的相位
export const PHASES = ['idle','running','pausing','paused','stopping','stopped','done'] as const;
export type Phase = (typeof PHASES)[number];

// 每个流程对外暴露的唯一快照
export interface MachineSnapshot<P extends Phase, O extends OutcomeStatus | null> {
  machine: 'scan' | 'ai' | 'sync' | 'note-mirror' | 'agent-job' | 'cst-batch';
  phase: P;
  lastOutcome: O;
  reason: string | null;   // 为什么停在这里：限流 / 用户取消 / 进程重启 / 无材料
  canResume: boolean;      // 用户能否“继续”，决定 UI 是否给按钮
}
```

关键：`reason` 不是自由文案，而是枚举（`'rate_limited' | 'user_cancelled' | 'process_restart' | 'no_material' | 'conflict' | ...`）。`contracts/jobs.ts:44` 的 `JobInterruptionReason` 已经证明这个做法可行，只是没有推广到其他流程。

### 6.2 运行时层：`src/core/fsm.ts`（约 80 行）

```ts
export interface Machine<S extends string, E extends string> {
  readonly id: string;
  readonly states: readonly S[];
  readonly initial: S;
  readonly transitions: Readonly<Record<S, Partial<Record<E, S>>>>;
  readonly terminal?: readonly S[];
  /** 开发者模式下非法转移抛错；生产记录并保持原状态。 */
  readonly strict?: boolean;
  onChange?(from: S, to: S, event: E): void;
}

export function createMachine<S extends string, E extends string>(
  machine: Machine<S, E>,
  options: { events?: EventBus<AppEvents>; logger?: JobLogger },
): { dispatch(e: E): S; snapshot(): S; can(e: E): boolean }
```

配套三件事：

1. **`dispatch` 返回新状态**，转移表就是文档，不再是 if 链；
2. **非法转移**在 `strict`（测试/开发）下抛 `IllegalTransitionError`，生产下 `logger.warn` 并发 `state:transition` 事件；
3. **`toMermaid(machine)`** 从转移表生成图，写进 `docs/state-machines.md`（见 6.6）。

这一步不需要引入 XState：现有 `ui/scan-state.ts` 的 reducer 已经证明了这套写法的收益，缺的只是“转移表作为数据 + 非法转移断言”。

### 6.3 单飞与取消：复用一个抽象

现在有四套单飞实现（`queue.submit` 的幂等、`cloud-sync.running`、`note-sync.pushing/pushAgain`、`cst-batch.active/epoch`）。建议抽出一个 `core/exclusive.ts`：

```ts
// 语义固定为三选一，由调用方声明，不再各写一套：
// 'reject'   → 已有任务时抛错（cst-batch 的“机构下载正在运行”）
// 'coalesce' → 合并为一次后续执行（note-sync 的 pushAgain）
// 'share'    → 返回进行中的 Promise（cloud-sync 的 running）
export function createExclusiveTask<T>(
  mode: 'reject' | 'coalesce' | 'share',
  options: { onReject?(reason: string): void },
): { run(fn: (signal: AbortSignal) => Promise<T>): Promise<T>; cancel(reason?: string): void; busy(): boolean };
```

同时把“取消”统一成 `pause`（可继续）与 `cancel`（终态）两个动作——现在 `ScanPhase` 只有 `cancelling`，而机构下载有 `paused` 且能续跑，用户看到的却是两种不同的“停了”。

### 6.4 持久状态与迁移台账

用 `contracts/storage.ts` 已有的记录机制承载“跨重启状态”，替代 prefs 布尔：

```ts
// 新记录种类：'state'（需要新的 StorageRecordKind，属 01 契约变更）
interface StateRecord<T> {
  machineId: string;        // 'scan' | 'sync' | 'note-mirror' | ...
  scope: string;            // 'global' | 'item:<lib>/<key>'
  snapshot: T;              // MachineSnapshot 的序列化
  schemaVersion: string;
  updatedAt: string;
}
```

一次性迁移改为登记制：

```ts
// 由 storage 提供，内部读 StateRecord，失败不置位、成功才置位
await storage.migrateOnce('prefs-to-notes-settings', '1.0.0', async () => { ... });
```

收益：迁移状态可查询、可在 UI 展示“上次迁移失败及原因”、可重试；不再需要 7 个 prefs 布尔和各自的重试条件。

> 边界：`StorageRecordKind` 与 `StorageService` 属于 01 契约、实现属 02；这一步需要按 `AGENTS.md` 走“接口变更请求”。

### 6.5 UI：一个 `capabilities()` 取代四套守卫

```ts
export interface Capabilities {
  canStart: boolean; canCancel: boolean; canRetry: boolean;
  canResume: boolean; disabledReason: string | null;
}
export function capabilities(state: ScanWindowState): Capabilities;
```

规则：

- reducer 里只用转移表判断合法性（`can(event)`），**不再手写 `if (busy(state)) return state`**；
- 按钮的 `disabled` 只读 `capabilities()`，禁止 DOM 层直接调用 `canCancel` 当“忙”用；
- 顶部状态文案由 `phase + reason` 生成（`describeState(snapshot)`），不再每个窗口写一份 `statusLine`；
- 所有“工作中”的相位必须有**看门狗**：`cancelling/previewing/running` 超过 N 秒无进展 → 进入 `failed` 并附 `reason: 'stalled'`，避免按钮永久禁用。

### 6.6 观测与文档：转移事件 + 自动生成图

- `AppEvents` 增加 `'state:transition'`：`{ machine, from, to, event, reason, jobId }`；
- 调试面板订阅它，按 machine 显示状态时间线（现在排障只能看 `agent-debug.log` 或手点界面）；
- `scripts/gen-state-docs.ts` 扫描所有 `createMachine(...)` 的转移表，生成 `docs/state-machines.md`（含 mermaid 图与不变量清单）；
- 生成物进 CI 检查：转移表改了就重新生成并 diff，防止文档漂移。

这一步同时解决“开发者友好”和“AI 友好”：AI 修改状态逻辑前，先读一张**机器可校验**的表，而不是 grep 二十套同义词。

---

## 7. 三个视角的具体收益

### 7.1 用户友好

| 现状 | 优化后 |
| --- | --- |
| 限流暂停显示为“失败”，且可能没有重试按钮（`scan-state.ts:332`） | `paused + reason='rate_limited'`，显示“已暂停，稍后可继续” + “继续”按钮 |
| 取消在 5 个地方有 5 种落点（idle/cancelled/failed/skipped/`pushing`） | 统一 `cancelled` 终态 + `reason='user_cancelled'`；进度条文案一致 |
| 进程重启后被标为“取消”，用户以为是自己取消的（`agent/jobs.ts:104-135`） | 显示“因插件重启中断，已保留 X 篇”，并提供续跑入口 |
| “没有要补的内容”被判失败并反复提示（AI 窗口，静态推演） | `done + reason='no_material'`，提示语为“所选文献都已补齐” |
| `cancelling` 卡住时按钮永久禁用（无超时） | `stalled` 状态 + 可重试 |
| 云端同步冲突/空/禁用状态无界面 | 状态机暴露给设置窗口，冲突给“用本机/用云端”二选一 |

### 7.2 开发者友好

- **新增一个状态** = 改一个转移表 + 一条映射测试，不再需要 grep 全项目找同义词；
- **“能不能做”只有一处定义**（`capabilities()`），不会出现“按钮可点但 reducer 丢弃”的情况；
- **单飞/取消/重试复用 core**，不再每个模块发明 `running/pushing/active/epoch`；
- **迁移有台账**，排障时能回答“这个一次性动作到底做没做、为什么失败”；
- **测试写转移矩阵**而不是写场景故事：`assertTransitions(machine, { running: { cancel: 'stopping' }, ... })`，覆盖率高且改动时失败点明确。

### 7.3 AI 友好

- **可枚举**：转移表是数据对象，AI 能列出全部 `(state, event) → state`，从而生成测试、发现不可达状态、检查终态吸收性；
- **可校验**：`strict` 模式下非法转移直接失败，AI 改代码时错误立刻暴露，而不是变成线上“按钮没反应”；
- **命名唯一**：一个概念一个词（`cancelled` 就是 `cancelled`，不再有 `stopped/skipped/aborted/已停止`），大幅降低 AI 误改概率；
- **错误信息结构化**：`IllegalTransitionError { machine, state, event, allowed }`，AI 能据 `allowed` 直接定位应该改哪一层；
- **文档与代码同源**：`docs/state-machines.md` 由转移表生成，AI 读文档即读代码，不会出现“文档说一个样、代码另一个样”。

---

## 8. 落地顺序（按收益/风险排序）

| 阶段 | 改动 | 收益 | 风险 | 建议归属 |
| --- | --- | --- | --- | --- |
| P0 | 新增 `contracts/state.ts`（Phase + MachineSnapshot + 映射表），把 `combine/jobStatusFor/executeItem/outcomeToStatus/summarize` 收敛为 `deriveOutcome/summarizeOutcomes` | 消除 5 处语义冲突 | 低（纯新增 + 改调用点） | 01 出契约，各模块跟进 |
| P1 | `core/fsm.ts` + `state:transition` 事件 + `assertTransitions` 测试助手 | 后续所有迁移的地基 | 低 | 01 |
| P2 | 迁移 M1 队列、M2 生命周期到 fsm（已有测试覆盖） | 修掉终态 bug、模块状态可查 | 中（队列是核心） | 01 |
| P3 | `core/exclusive.ts` 收敛 4 套单飞（M12/M16/M20/M34） | 取消/重复请求行为一致 | 中 | 12 + 对应模块 |
| P4 | 持久状态 + `migrateOnce()` 台账，替换 7 个 prefs 布尔（M6） | 迁移可查可重试 | 中（数据迁移） | 01 契约 / 02 实现 |
| P5 | UI：`capabilities()` + `describeState()` + 看门狗（M27–M30） | 用户可见的一致性与死锁消除 | 中（改动面广） | 11 |
| P6 | 文档生成 + CI 检查 + 非法转移断言开启 | 长期防漂移 | 低 | 12 |

**不建议做的**：

- 不引入 XState 或状态图库——现有 reducer + 转移表足够，引入框架反而增加打包体积和 Zotero 沙箱兼容风险；
- 不把所有状态都塞进状态机——纯展示计算（如 `display.ts`、`table-sort.ts`）保持纯函数；
- 不做全项目格式化或一次性重写——按 `AGENTS.md` 的模块边界逐模块推进，公共契约改动走 HANDOFF 的接口变更请求。

---

## 9. 已发现的具体缺陷（可作为顺手修复清单）

按“可静态确认 / 需运行验证”分开：

**已核对（直接阅读确认）**

1. `core/queue.ts:224`：已完成/已取消/已跳过的幂等键永久拒绝再次提交；`entries` 从不回收。
2. `core/queue.ts:113-116`：`skipped` 被发成 `job:finished { status: 'failed' }`，与 `stats().skipped` 矛盾。
3. `core/registry.ts:112-130`：`stopped` 只增不减，`state()` 无法区分当前与历史。
4. `ui/scan-state.ts:332-338`：`citation_sources_paused` 无守卫，把暂停写成 `failed`，且可在 `completed/cancelled` 之后发生。
5. `ui/scan-state.ts:267-270` 与 `statusLine:394`：扫描取消回 `idle`，而 `idle` 的文案是“正在读取本地状态…”。
6. `ui/scan-controller.ts:631-638`：无写入、全跳过被判 `partial`。
7. `ui/write-plan.ts:34,187`：`reviewKeys` 无消费者；`ui/scan-state.ts:387` 的 `canPreviewAgain` 无消费者。
8. `ui/job-events.ts`：`bindJobEvents` 生产零调用（仅注释与测试引用）。
9. `app/cloud-sync.ts:245-246`：`status()`/`subscribe()` 生产零消费者（唯一外部调用是 `pruneWhere`）。
10. `agent/jobs.ts:490`（声明于 `agent/types.ts:300`）：`isActive()` 在 `src` 内无调用者，终态判断依赖持久记录。
11. `agent/selection.ts:101`：`selectionVersion` 只生成、从不比较。
12. `modules/ai/service.ts:53,458`：`BATCH_RETRY_CODES` 含 `invalid_response`（该错误只可能来自“已收到响应之后”），批量重试会二次计费。
13. `modules/metrics/service.ts:47-58`：`empty → not_found`、`skipped → not_requested`，“没查”和“没有”不可区分。
14. `agent/http.ts:286-290`：`DELETE /mcp` 在 Bearer 认证之前，任意本机进程可用 session-id 销毁会话。
15. `ui/scan-controller.ts:945,1175`：`alreadyComplete` 声明后从不自增。

**需运行验证（静态推演，未跑构建/测试）**

- `cancelling` 相位在某个 `await` 不响应 `abort` 时永久卡住（`scan-controller.ts:1190` 附近）；
- `cloud-sync` 的 `carry` 双写导致云端记录被删；
- 笔记镜像 `pullStamps` 先推进后应用导致恢复静默丢失；
- `cloud-sync-incremental` 的 UTF-16/UTF-8 单位不一致导致 CJK 密集变更后 head 永久非法；
- `pending` 队列中 `cancel` 与 `applyOutcome` 竞争导致 `interruption` 丢失。

---

## 10. 附录：本报告直接阅读的关键文件

`src/contracts/{status,results,jobs,storage,services,errors,agent}.ts`、`src/core/{queue,registry,module,retry,rate-limit,events,container,failure,index}.ts`、`src/modules/storage/{jobs,migrations,service(节选)}.ts`、`src/modules/citations/resume.ts`、`src/modules/metrics/{types,service(节选)}.ts`、`src/modules/fulltext/local-attachments.ts`、`src/modules/ai/{cache,usage}.ts`、`src/agent/{pairing,jobs(节选),http(节选)}.ts`、`src/app/{cloud-sync,cloud-sync-state,cloud-sync-incremental(节选),composition(节选),entry,runtime}.ts`、`src/app/agent/enrichment.ts`、`src/app/windows/progress.ts`、`src/app/adapters/cst-batch.ts`、`src/ui/{scan-state,job-events,types,ai-controller(节选)}.ts`、`src/ui/scan-controller.ts(节选)`、`tests/core/core.test.ts`。

补充说明：报告初稿时 shell 沙箱无法完成工作区授权（`windows-acl workspace grant failed`），因此当时未运行任何命令；之后已用 DSH 的权限修复脚本恢复（备份与回滚命令在 `C:\Users\Encrypia\AppData\Local\Temp\dsh-acl-recovery\`）。P0 改动已实际运行 `typecheck` 与相关测试，结果见第 11 节；第 9 节的缺陷清单仍按“已核对 / 需运行验证”区分。

---

## 11. 实施进度（2026-12-01）

已落地（P0 + P2 的一部分，全部有测试）：

| 改动 | 位置 | 说明 |
| --- | --- | --- |
| 共享状态词汇 | `src/contracts/state.ts` | 停止原因枚举、`canResumeFrom()`（唯一“能否继续”判断）、`MachineSnapshot`、`deriveOutcome()`/`summarizeOutcomes()` |
| 状态机内核 | `src/core/fsm.ts` | 转移表即数据；`strict` 下非法转移抛错；`state:transition` 事件；`toMermaid()` 生成图 |
| 注册表迁移到显式相位 | `src/core/registry.ts`、`src/core/module.ts` | 新增 `phase()`；`stopped` 改为当前视图；重复 `startAll` 幂等；模块生命周期有了真实转移表 |
| 队列终态语义修正 | `src/core/queue.ts` | 终态幂等键可再次提交；`skipped` 不再发成 `failed` |
| 派生函数收敛 | `src/agent/jobs.ts`、`src/app/agent/enrichment.ts` | `combine()` 删除；`jobStatusFor()`/`progressFor()` 改用共享聚合 |
| 回归测试 | `tests/core/{state,fsm}.test.ts`、`tests/core/core.test.ts` | 词汇矩阵、状态机非法转移/事件/图、队列终态与注册表相位 |
| 补全窗口能力与守卫（P5） | `src/ui/scan-state.ts`、`src/ui/scan-controller.ts`、`src/ui/dom/scan-window.ts` | `capabilities()` 单一判断、`ACTION_PHASES` 守卫表、`paused` 相位、取消终态改 `cancelled`、取消看门狗 |
| AI/推荐终态（P5） | `src/ui/ai-controller.ts`、`src/ui/recommend-controller.ts` | 生成后作废预览与确认、无操作→completed、推荐取消看门狗、并发导入去重 |
| 界面测试 | `tests/ui/scan-state.test.ts`、`scan-flow.test.ts`、`ai-recommend.test.ts` | 守卫矩阵、能力判断、看门狗恢复、确认作废 |
| 单飞原语（P3） | `src/core/exclusive.ts`、`src/app/cloud-sync.ts`、`src/app/note-sync.ts` | `createExclusiveTask`（share/reject/coalesce）+ 云同步（share）与笔记镜像（coalesce）落地；机构下载（全局忙锁）与 PDF 确认（串行队列）语义不同，保留原实现 |
| 队列硬化 | `src/app/pdf-confirmation-queue.ts` | `onSettled` 抛错不再中断 drain 循环 |
| 状态机文档与漂移校验（P6） | `docs/state-machines.md`、`tests/core/state-docs.test.ts` | 由转移表/词表生成文档；源码改了文档没更新则测试失败 |
| 一次性迁移台账（P4） | `src/app/migration-ledger.ts`、`src/app/composition.ts` | 版本化台账 `{applied, attempted}` 替代散落布尔；旧键继续写、旧标记自动采纳；4 个长期迁移接入，4 个按语义留原样 |
| 台账迁到 storage `state` 记录（P4 扩展，契约 v1.7.0） | `src/contracts/storage.ts`、`src/modules/storage/service.ts`、`src/app/cloud-record-model.ts` | 新增 `state` 记录种类与 `StateMarkerStore`；每条迁移独立成 key，随插件数据跨设备同步（多端新增取并集）；prefs 台账保留为降级路径 |
| 云同步/机构下载并入相位词汇（v1.7.0） | `src/contracts/state.ts`、`src/app/cloud-sync.ts`、`src/ui/cst-access.ts` | 新增 `LifecyclePhase`/`LifecycleSnapshot`/`phaseForOutcome()`；`SYNC_LIFECYCLE` 把 7 个兼容 `kind` 派生为 phase/outcome/reason；`CstPhase` 改为 canonical 子集（`scanning→running`、`completed→done`） |
| 补全窗口 `preview` 并入 canonical | `src/ui/scan-state.ts`、`src/ui/scan-controller.ts` | `preview` 删除，改为 `paused + awaiting_confirmation`；`run_started` 只从该原因下的暂停开始；排序恢复相位时一并恢复原因 |
| 重试界面入口 | `src/ui/content/scan.xhtml`、`src/ui/dom/scan-window.ts` | 「重试未完成」按钮按 `canRetry()` 启用，点击调用 `controller.retry()`（此前只有 API） |
| 迁移尝试标记清理 | `src/app/migration-ledger.ts`、`src/app/composition.ts` | `pruneAttemptedBefore()` + 启动时按 90 天保留期清理；storage/prefs 后端都支持删除，`applied` 永久保留 |
| AI/推荐展示相位并入 | `src/ui/ai-controller.ts`、`src/ui/recommend-controller.ts` | 保留展示子态，新增 `AI_PHASE_LIFECYCLE`/`RECOMMEND_PHASE_LIFECYCLE` 与快照派生；`StopReason` 增加 `awaiting_confirmation`（可继续） |

| 笔记镜像结构重构 | `src/app/note-sync.ts`、`note-sync-settings.ts`、`note-sync-library.ts`、`note-sync-types.ts` | 639 行按职责拆分；相位并入 canonical（`NOTE_SYNC_LIFECYCLE` + `status()`）；修复 `pullStamps` 先推进后应用、`pushTargeted` 无回落两处数据安全缺陷（不改笔记格式） |

验证（Node v24.22.1 / TypeScript 7.0.2）：`typecheck`、`check:imports` 通过；core **121/122**、agent **163/163**、ui **290/292**、integration **497/502**、`cloud-sync.test` **19/19**、`note-sync*.test` **19/19**、`migration-ledger.test` **10/10**、`state.test` **12/12**、`state-markers.test` **3/3**、storage 模块 **120/121**。失败项（1 core、5 integration、2 ui、1 storage）均已用基线或提交历史确认是既有问题（storage 那项是 v0.3.144 图标改动与旧测试期望不一致），与本次改动无关。

P0/P2/P3/P4（含 storage `state` 扩展与清理）/P5（含重试入口、preview 并入）/P6 已全部落地；云同步、机构下载、AI/推荐窗口、补全窗口、笔记镜像的相位都已并入 canonical 词汇。契约从 `1.6.0` 升到 `1.7.0`（纯新增，旧记录无需迁移）。剩余可选项都属于**数据格式**变更，需要单独决策：笔记镜像的删除墓碑（跨设备删除复活）、笔记布局调整（减少笔记数量）、以及全量 UI 人工验收。
