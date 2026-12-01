# 基础架构与公共契约交接

状态：**contracts v1.2.0 已冻结**；框架能力与 mock 已交付并有测试；`types/zotero.d.ts` 已按 Zotero 10.0.6 实际源码补齐；尚未接入真实 Zotero 运行时。

## 导出接口与契约版本

- 契约版本：`1.2.0`（[src/contracts/version.ts](../contracts/version.ts) 的 `CONTRACTS_VERSION`、`SCHEMA_VERSION`）
- 契约文档：[src/contracts/README.md](../contracts/README.md)（含 v1.1.0 的 16 项、v1.1.1 的 4 项、v1.1.2 的 6 项、v1.1.3 的 9 项、v1.2.0 的 13 项增补）
- 契约入口：`src/contracts/index.ts`（全部类型与工厂函数）
- 服务接口：`ServiceMap` 十二个服务 —— `identity`、`storage`、`settings`、`abstract`、`affiliation`、`fulltext`、`citations`、`metrics`、`ai`、`notes`、`keywords`、`recommendations`；由 `SERVICE_NAMES` 固定，DI 容器拒绝未声明名称。
- 新增文件：`http.ts`（`HttpClient`）、`settings.ts`（来源开关/顺序/模板/自定义来源）、`affiliation.ts`（机构与国家）。
- Zotero 类型：`types/zotero.d.ts`，只声明用到的成员，依据 `E:\Zotero\app\omni.ja`（Zotero 10.0.6，BuildID 20261007）实际源码核对。
- 核心能力（`src/core/index.ts`）：
  - `createServiceContainer()`：只注册契约声明的服务，重复注册/冻结后注册报错。
  - `createModuleRegistry()`：按 `provides`/`requires` 拓扑排序，循环依赖、缺依赖、启动失败回滚均报错。
  - `createEventBus<AppEvents>()`：`AppEvents` 定义 job/module/provider 事件；订阅者异常隔离。
  - `createJobQueue()`：幂等键去重、并发上限、按来源限速、限流跳过、取消、进度事件。
  - `withRetry()` / `backoffDelay()`：只重试超时与 5xx，指数退避有上限，等待期间可取消。
  - `createRateLimiter()`、`createLogger()`、`createMemorySink()`。
- Mock：`src/contracts/mocks/index.ts` —— `createMockServices()`（带调用记录）、`createMockJobContext()`（固定时钟、可取消）、`fixture*` 样例数据。

## 配置与依赖

- 运行/构建：Node v24.22.1（`E:\nodejs`）、TypeScript 7.0.2、`@types/node` 24.x（`devDependencies`，无运行期第三方依赖）。
- 编译配置：`tsconfig.json`（`noEmit` 类型检查，`strict` + `noUncheckedIndexedAccess`）、`tsconfig.build.json`（→ `dist/`）、`tsconfig.test.json`（→ `dist-test/`）。
- 命令：`npm run typecheck`、`npx tsc -p tsconfig.build.json`、`npm test`。
- 无密钥、无 Zotero 写入、无网络请求。

## 验证结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（exit 0） |
| `npm test` | **760 tests / 760 pass / 0 fail**（Node v24.22.1，TypeScript 7.0.2；含 01 自身 92 项与批次 1–4 各模块） |
| `python build.py`（0.1.6 基线回归） | 生成的 XPI SHA256 与 `startup-verification.json` 记录的 `a5be72a8…` 一致 |

测试覆盖的失败与边界行为（`tests/core/`）：

- 状态：非终态判定、`partial` 必须带说明、未知状态字符串被拒。
- 错误：5xx/超时可重试，429/403 跳过来源，身份不匹配与取消不重试；消息里密钥被替换且 ≤300 字符。
- provenance：`2026` 这类年份串被拒，必须带时间的 ISO 8601。
- `ProviderResult`：`value`/`provenance` 只在 success/partial 存在，failed 必须带 error。
- 证据：非正页码、空章节名报错；超长 quote 截断到 2000。
- 身份：仅题名匹配不得自动写入；强标识符但置信度不足仍需复核。
- 队列：幂等键重复入队被拒；429 后同批次跳过该来源；取消排队与运行中任务；进度事件递增。
- 重试：退避序列 `[100, 200]`、上限封顶、等待中取消。
- 生命周期：拓扑顺序与逆序停止、循环依赖、缺依赖、启动失败回滚。
- 日志：敏感字段整值替换、消息密钥替换、级别过滤、子作用域。

## 已知限制与待集成事项

- **未接入 Zotero**：契约与核心为纯 TS，无 `Zotero.*` 调用；`types/zotero.d.ts` 已声明用到的 API（依据 10.0.6 源码核对），未声明的 API 使用前必须重新核对。
- **测试输出目录可并行**：`npx tsc -p tsconfig.test.json --outDir work/tsc/<模块>` 已验证可用（`work/` 已 gitignore），并行子 agent 不会争用 `dist-test/`。
- **写入与 AI 的强制隔离靠接口约定**：`StorageService` 是唯一声明写入的服务，`AiService.generateStructured` 是唯一声明 AI 出网的接口；静态越界导入检查留待 12（集成）。
- **无持久化实现**：存储迁移、导入导出、撤销只有契约与 mock，真实实现在 02。
- **0.1.2 快照来源**：已安装包被 0.1.6 覆盖，快照取自 `backups/paper-enricher-before-20261023-014640.xpi`，哈希与来源见 [legacy/0.1.2/SOURCE.md](../../legacy/0.1.2/SOURCE.md)。
- **根入口未改**：`src/main.js` 等 0.1.6 单体入口保持原样，`build.py` 仍按 0.1.6 构建；切换到模块化入口由 12 负责。

## 接口变更请求

暂无；公共文件不得由业务模块自行修改。业务模块需要的契约补充请写在本模块 HANDOFF 的“接口变更请求”，由本任务集中修订并提升 `CONTRACTS_VERSION`。

## 隐式状态机治理（P0/P2，2026-12-01）

背景与全景见 [docs/implicit-state-machines-review.md](../../docs/implicit-state-machines-review.md)。本次只做“新增词汇 + 收敛派生 + 修正核心状态语义”，未迁移 UI/云同步/笔记镜像。

### 新增导出（纯新增，不破坏既有签名）

- `src/contracts/state.ts`：
  - `STOP_REASONS` / `StopReason` / `isStopReason()`：停止原因枚举（用户取消、进程重启、限流、拒绝访问、无材料、冲突、看门狗、网络、未知）。
  - `canResumeFrom(reason)`：**唯一**的“能否继续”判断，供 UI 不再各自推断。
  - `MachineSnapshot` / `createMachineSnapshot()`：可序列化的状态机快照（含 `canResume`）。
  - `deriveOutcome(statuses)` / `summarizeOutcomes(statuses)` / `OutcomeSummary`：多结果聚合的唯一实现，取代分散的 `combine()` 等。
- `src/core/fsm.ts`：`createStateMachine()`、`validateMachineDefinition()`、`toMermaid()`、`IllegalTransitionError`、`MachineDefinition`/`MachineOptions`/`StateMachine`/`TransitionInfo`。转移表是数据；`strict` 下非法转移抛错，生产下记录并保持原状态。
- `AppEvents['state:transition']`：`{ machine, from, to, event, at }`，供调试面板/日志形成状态时间线。
- `ModulePhase` / `ModuleEvent`、`ModuleRegistry.phase(id)`：可查询单个模块当前相位（未注册返回 `null`）。
- `src/core/exclusive.ts`：`createExclusiveTask()`（`share` 共享进行中的 Promise / `reject` 拒绝新请求 / `coalesce` 立即返回占位值并通知补跑）、`EXCLUSIVE_MODES`、`ExclusiveBusyError`。用于统一各模块私有的“同一时刻只跑一个”，并让 busy 语义显式化。

### 行为变更（集成方需注意）

| 位置 | 变更 | 原因 |
| --- | --- | --- |
| `core/queue.ts` | 已完成/已取消/已跳过的幂等键**可以再次提交**；只有 `queued`/`running` 阻止重复入队 | 旧实现除 `failed` 外永久拒绝，长会话里同一篇文献无法重新补全，与注释“未完成期间不得重复入队”不符 |
| `core/queue.ts` | `job:finished` 的 `skipped` 由 `failed` 改为 `not_requested` | “限流跳过”不是失败；旧实现让事件订阅方把跳过显示成错误，且与 `stats().skipped` 矛盾 |
| `core/registry.ts` | `state().stopped` 改为**当前**相位视图（不再累计历史）；新增 `phase()`；重复 `startAll` 只补齐未启动模块；`stopAll` 即使某模块抛错也会清理启动顺序 | 旧实现无法回答“模块现在是否在运行”，`stopped` 只增不减 |
| `agent/jobs.ts` | `jobStatusFor()` 终态聚合改用 `deriveOutcome()`：空条目 → `not_requested`（原 `not_found`）；仅 `partial` 条目 → `partial`（原 `success`） | 与契约 `partial` 语义对齐；`not_found` 表示“来源没有”，不表示“任务没有条目” |
| `agent/jobs.ts` | `progressFor()` 改用 `summarizeOutcomes()`，计数口径保持不变（`cancelled` 仍并入 `skipped`，因 `JobProgress` 无该字段） | 去重实现，不改变可观察计数 |
| `app/agent/enrichment.ts` | 删除本地 `combine()`，改用 `deriveOutcome()` | 语义完全等价，消除重复实现 |

### 验证结果（本机，Node v24.22.1 / TypeScript 7.0.2）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（exit 0） |
| `npm run test:core` | 112 tests / 111 pass / 1 fail |
| `node --test "dist-test/tests/agent/*.test.js"` | 163 / 163 pass |
| `node --test "dist-test/tests/ui/job-events.test.js"` | 3 / 3 pass |
| `node --test "dist-test/tests/integration/*.test.js"` | 486 tests / 481 pass / 5 fail |
| `node --test "dist-test/tests/ui/*.test.js"` | 275 tests / 273 pass / 2 fail |

既有失败（**与本次改动无关，已用 `git stash` 基线复跑确认**）：

- `tests/core/contracts-v120.test.ts`：默认权限期望只有 `read`+`fill_missing`，实际含 `write_collection`（契约与实现不一致，待 01 决定改哪边）。
- `tests/integration/{agent-material,automatic-pdf-policy,scenarios}.test.ts`：5 项 PDF 文本抽取/出版社停用策略/CST 交接断言失败（环境与夹具相关）。
- `tests/ui/xhtml-scripts.test.ts`：`pdf-identity.xhtml`、`reference-order.xhtml` 的 `<script>` 位置断言失败。

### 已知限制与待集成事项

- `contracts/state.ts` 与 `core/fsm.ts` 已被 `agent/jobs.ts`、`app/agent/enrichment.ts`、`core/registry.ts` 使用；UI 的补全/AI/推荐相位已迁移（见 `src/ui/HANDOFF.md`）；云同步的 `SyncStatus` 枚举与笔记镜像的相位尚未统一到 `contracts/state.ts`。
- `core/exclusive.ts` 已在 `app/cloud-sync.ts`（share）与 `app/note-sync.ts`（coalesce）落地；`cst-batch`（全局忙锁）与 `pdf-confirmation-queue`（串行队列）语义不同，未迁移（原因见 `src/app/HANDOFF.md`）。
- 一次性迁移已收敛为台账：优先用 storage 的 `state` 标记记录（v1.7.0 契约，[src/app/migration-ledger.ts](../app/migration-ledger.ts)），未提供该能力时退回 prefs JSON；失败可查可重试，记录随插件数据跨设备同步。
- 契约 v1.7.0（2026-12-01，纯新增）：`STORAGE_RECORD_KINDS` 增加 `state`；`StorageService.state?: StateMarkerStore`（`readMarker`/`writeMarker`/`removeMarker`/`listMarkers`）。状态标记载荷固定为空对象、时间在记录 `updatedAt`，云同步按 key 三路合并（多端新增为并集）。`CONTRACTS_VERSION` 同步为 `1.7.0`，`docs/ARCHITECTURE.md` 的数据边界不变。
- 同版本新增流程相位词汇（`contracts/state.ts`）：`LIFECYCLE_PHASES`/`LifecyclePhase`、`isActivePhase()`、`isTerminalPhase()`、`phaseForOutcome()`、`LifecycleSnapshot`。云同步与机构下载已并入；云同步保留兼容字段 `kind`，由导出的 `SYNC_LIFECYCLE` 映射派生 phase/outcome/reason，机构下载 `CstPhase` 直接采用 canonical 值。
- 本次为**纯新增契约文件**，未提升 `CONTRACTS_VERSION`；若要求版本化，请 01 决定是否记为 v1.3.0 增补。

### 单飞原语与云同步落地（P3 增量，2026-12-01）

- 新增 `tests/core/exclusive.test.ts`：覆盖 share 共享同一 Promise、reject 立即失败与自定义错误、coalesce 占位返回 + `onCoalesce` 通知、执行失败释放 busy、`idle()` 等待结束、coalesce 缺少占位值的编程错误。
- `app/cloud-sync.ts` 私有 `running` 与手工单飞删除，改为 `createExclusiveTask<SyncStatus>({ mode: 'share' })`；`stop()` 用 `idle()`。
- `app/note-sync.ts` 的 `pushing/pushAgain` 改为 `createExclusiveTask<NotePushStats>({ mode: 'coalesce' })`，`pushAgain` 仅保留为调用方补跑策略。
- 验证：core **117/118**（新增 6 项，1 项既有失败）、`tests/integration/cloud-*.test.js` **72/72**、`note-sync*.test` + `pdf-confirmation-queue.test` **21/21**、integration 482/487、ui 286/288、agent 163/163 均为既有失败之外的通过。

### 状态机文档与漂移校验（P6，2026-12-01）

- `src/core/registry.ts` 导出 `MODULE_MACHINE`（模块生命周期转移表）、`src/ui/scan-state.ts` 导出 `ACTION_PHASES`（补全窗口动作-相位守卫表）、`src/core/exclusive.ts` 导出 `EXCLUSIVE_MODES`，供文档生成与外部校验读取。
- 新增 `tests/core/state-docs.test.ts`：从上述数据与 `contracts/state.ts`、`contracts/status.ts` 生成 [docs/state-machines.md](../../docs/state-machines.md)，包含词表、模块生命周期 mermaid 图与转移表、补全窗口守卫矩阵、单飞语义。
- 普通测试会比对文档内容：**源码改了而文档没更新就失败**，避免“文档说的和代码走的不是一回事”。更新命令：`$env:UPDATE_STATE_DOCS=1; node --test "dist-test/tests/core/state-docs.test.js"`。
- 第 6 节“迁移现状”是人工维护段落，不参与漂移校验。
- 验证：core **118/119**（新增 1 项，1 项既有失败）、ui 286/288、integration 482/487、agent 163/163。

