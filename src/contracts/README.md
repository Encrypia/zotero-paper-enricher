# 公共契约 v1.1（已冻结）

版本：`1.7.0`，见 [version.ts](version.ts) 的 `CONTRACTS_VERSION`。

1.7.0（纯新增）：`STORAGE_RECORD_KINDS` 增加 `state`；`StorageService` 增加可选能力 `state`（`StateMarkerStore`：`readMarker`/`writeMarker`/`removeMarker`/`listMarkers`）。
状态标记只保存 key 与记录时间（载荷固定为空对象，时间在记录 `updatedAt`），用于迁移台账等“某个状态点是否发生过”，并随插件数据跨设备同步：每条迁移独立成 key，多端新增是并集，不会互相覆盖。旧记录无需迁移；未提供该能力时调用方退回 prefs 台账。
同版本还新增流程相位词汇：`LIFECYCLE_PHASES`/`LifecyclePhase`（idle/running/pausing/paused/stopping/stopped/done）、`isActivePhase()`、`isTerminalPhase()`、`phaseForOutcome()`、`LifecycleSnapshot`。云同步的 `SyncStatus` 仍保留兼容字段 `kind`，但 `phase`/`outcome`/`reason`/`canResume` 由 `SYNC_LIFECYCLE` 派生；机构下载 `CstPhase` 直接采用该词汇（旧 `scanning`→`running`、`completed`→`done`）。`StopReason` 增加 `awaiting_confirmation`（等用户确认，可继续），用于 AI 窗口 `ready` 这类展示子态。AI/推荐窗口保留自身展示相位，通过 `AI_PHASE_LIFECYCLE`/`RECOMMEND_PHASE_LIFECYCLE` 与 `aiLifecycleSnapshot()`/`recommendLifecycleSnapshot()` 派生 canonical 视图。

1.4.0（破坏性）：移除 AI 关键词索引与词库，关键词只保留作者关键词（OpenAlex / EuropePMC，写成 `pe/kw:` 标签）。
删除 `contracts/keywords.ts`（`KeywordIndex`/`KeywordTerm`/`KeywordQuery`/`EmbeddingProvider`）、
`KeywordsService`、`StorageService.keywords`（`KeywordStore`）、`AgentContentReader.readKeywords`、
`AgentKeywordView`、`AgentSurface.getKeywords()` 与 `AGENT_TOOL_NAMES` 中的 `get_keywords`。
`STORAGE_RECORD_KINDS` 保留 `keyword_index` 字面量，仅用于一次性清理旧记录。

1.3.9：AgentSurface 新增只读 getAffiliations；AgentContentReader 可选 readAffiliation 与 AgentAffiliationView 返回插件已有作者机构、国家、来源及人工编辑状态。未保存为 null，不从学位授予单位推断，不触发抓取或 AI；无通道和读取失败不冒充数据缺失。

1.3.7：新增可选引文摘要读取、增量分页写入及 persistOnly 请求；参考文献显式编号和空位列表，citationRecord 的 DOI 列表允许 null。持久缓存为 DOI 列表及续抓状态，未知原文编号保持未确认，不以接口返回顺序伪造原文编号。

1.3.6：CitationGraphPage 增加可选 sourcesPaused，表示该方向所有可用来源在本次任务停用。界面据此跳过不可用方向并提示稍后继续，不解析展示文字判断状态。

1.3.5：writeCitationGraph 增加可选 checkpoint 模式，逐页原子保存关系与游标并保留轻量操作历史，避免每页复制整图撤销快照；citationGraphPending 区分总次数与来源关系完整性。旧记录可直接读取和续抓。

1.3.4：CitationStatistics 可选 annualCitations 保存单来源年度引用及覆盖范围；推荐理由增加累计高被引、近期高被引、Top 期刊及可选年份证据。旧数据仍兼容，缺少年度数据不视为零。

1.3.3：StoredMetricSet 增加可选 journal 身份（无数值也能登记期刊）；MetricsService.lookupJournal 增加可选 systems/forceRefresh 参数；CustomHttpSource 可声明 metricSystems。journal-cache.ts 提供按体系仅留最新有效年度、缺字段合并、ISSN/别名匹配；期刊缓存不再设置有效期，保留各体系来源的更新日期。

1.3.2 增加正式的 `affiliation` 存储记录种类及 `StoredAffiliation` 载荷；已有可选 `StorageService.affiliations` 的方法签名不变。新记录复用统一历史、导出与撤销，旧记录无需重写。

2026-10-25：经用户授权，AgentContentReader 增加可选 readAbstract/readText，只读取现有摘要和本地 PDF 定位文本；get_abstract/get_text_chunks 从预留工具提升为已实现工具。未注入读取端口时仍返回 not_ready，正文响应限制页数、片段数与字符数。
冻结后公共接口变更只能由基础任务集中处理；业务模块的诉求写入本模块 HANDOFF 的“接口变更请求”。

## 通用约定

| 约定 | 内容 |
| --- | --- |
| 数值缺失 | 一律 `null`，真实零值写 `0`，两者不得混用（被引次数、指标值、token 用量都遵守） |
| 状态 | `not_requested` / `running` / `success` / `partial` / `not_found` / `failed` / `cancelled`（[status.ts](status.ts)） |
| 抓取时间 | `provenance.fetchedAt` 必须是带时间的 ISO 8601 字符串；`2026` 这类年份串会被拒绝 |
| 来源 | 每条外部数据都带 `Provenance`：`provider`、`sourceUrl`、`fetchedAt`、`schemaVersion`、`method`、`note` |
| 部分结果 | `partial` 必须写出覆盖说明 `note`，不允许“看起来成功”的截断结果 |
| 身份 | 跨设备唯一键为 `libraryId + itemKey`（`itemRefKey()`），禁止使用 Zotero `itemID` |
| 证据 | 页码未知时用 `section` / `fragmentId` 定位，禁止编造页码；`quote` 只放原文片段 |
| 日志 | 用 `redactSecrets()` 脱敏，密钥整值替换、字段名保留；日志不得写全文 |

## 类型清单

| 契约 | 文件 | 关键字段与可空性 |
| --- | --- | --- |
| `WorkIdentity` | [identity.ts](identity.ts) | `item` 仅库内条目有值；`doi`/`pmid`/`arxivId`/`openAlexId`/`semanticScholarId` 缺失为 `null`；`year` 缺失为 `null`；`matchConfidence` 0..1；仅题名匹配时上限 `TITLE_ONLY_CONFIDENCE_CEILING`(0.5) |
| `JournalIdentity` | [identity.ts](identity.ts) | `issn`/`issnL` 优先身份，`title`/`aliases` 仅辅助 |
| `Evidence` | [evidence.ts](evidence.ts) | `locator.kind` 为 `page`/`section`/`fragment`/`field`；`quote` 最长 2000 字符 |
| `Provenance` | [provenance.ts](provenance.ts) | `sourceUrl`、`method`、`note` 可为 `null`；`fetchedAt`/`schemaVersion` 不可为空 |
| `Job` / `JobContext` | [jobs.ts](jobs.ts) | `idempotencyKey` 保证同一未完成任务不重复入队；`JobContext` 带 `signal`、`logger`、`reportProgress`、`now` |
| `ProviderResult<T>` | [results.ts](results.ts) | `value` 仅在 `success`/`partial` 非空；`provenance` 同；`error` 仅 `failed` 非空；用 `isValidProviderResult()` 校验 |
| `AbstractResult` | [abstract.ts](abstract.ts) | `AbstractKind` 区分 `original`/`translation`/`ai_summary`，只有 `original` 可写 `abstractNote`；`shouldWriteAbstract()` 只填空值且 ≥40 字符 |
| `FulltextResult` | [fulltext.ts](fulltext.ts) | `attachment` 缺失为 `null`；`attachmentRecordOnly` 表示有记录无本地文件；`ocrRequired` 首版不实现 OCR，只标记 |
| `CitationEdge` | [citations.ts](citations.ts) | 方向固定 `citingWork → citedWork`；`unresolved` 保留未解析记录；不同来源计数禁止相加（`forbidCrossSourceSum()`） |
| `JournalMetric` | [metrics.ts](metrics.ts) | `metricYear` 缺失为 `null`，禁止用抓取年份冒充；`formatMetricLabel()` 同时输出体系与年份 |
| `AiNote` | [notes.ts](notes.ts) | `abstractOnly` 时必须标记 `unknownFields`；`validateNote()` 校验证据必须来自输入 |
| `Recommendation` | [recommendations.ts](recommendations.ts) | 默认模式 `not_in_collection` 指“不在当前收藏夹”；`not_cited_in_draft` 需草稿清单（`canUseDraftMode()`） |
| 存储 | [storage.ts](storage.ts) | `StorageService` 是唯一写入入口；`WriteOutcome.status` 为 `written`/`skipped`/`conflict`/`denied`/`failed`；撤销需 `undoToken` |
| 服务表 | [services.ts](services.ts) | `ServiceMap` 的十二个服务名由 `SERVICE_NAMES` 固定，DI 容器拒绝未声明名称 |
| HTTP | [http.ts](http.ts) | `HttpClient` 统一超时/取消/状态码；自定义来源仅 https，地址禁止内嵌凭据 |
| 设置 | [settings.ts](settings.ts) | 模块 → 字段 → 途径（开关 + 顺序 + 模板）；`resolveDisplayPreference()` 与 `shouldAnnotateSource()` 统一“按顺序取第一个有数据的、非首选才标注” |
| 机构 | [affiliation.ts](affiliation.ts) | 一篇文章多个机构；机构与国家成对；国家显示 `美国（US）`，用 `Intl.DisplayNames` 本地化 |

## 契约 v1.1.0 增补（全部为新增，不改 v1.0.0 字段语义）

| # | 增补 | 用途 |
|---|---|---|
| 1 | `HttpClient` / `HttpResponse` / `validateCustomSourceUrl()` | 03/04/05/06/07 共用，避免各自重复定义 |
| 2 | `ProviderSetting` / `FieldSettings` / `ModuleSettings` / `SettingsStore` | 用户可逐项开关、排序、新增来源 |
| 3 | `DisplayPreference` + `resolveDisplayPreference()` / `shouldAnnotateSource()` | 统一来源展示规则 |
| 4 | `CustomHttpSource` / `validateCustomHttpSource()` / `fillUrlTemplate()` / `extractByPath()` | 用户自定义来源（URL 模板 + 端点 + 字段映射） |
| 5 | `MetricDisplayTemplate` / `renderMetricDisplay()` / `validateMetricTemplate()` | 分区模板；全无数据输出 `—，—，—` |
| 6 | `JournalMetric.topJournal` + `topState()` / `renderTopBadge()` | Top 期刊三态（🔥 / 空 / ?） |
| 7 | `renderImpactFactor()` | IF 独立字段，1 位小数 |
| 8 | `AiStructuredRequest.confirmation` + `isConfirmedForSend()` | 未预览确认不得发送 |
| 9 | `TagRemovalPlan` + `StorageService.planTagRemoval()` / `removeTag()` | 全库剔标签：预览 + 输入确认 + 可回滚 |
| 10 | `EmbeddingProvider`（仅接口） | 向量检索预留，默认不启用 |
| 11 | `StorageService.addItemFromIdentity()` / `addExistingItemToCollection()` + `ItemAddOutcome` | 推荐结果入库/入夹 |
| 12 | `RecommendationRequest.seedItems` | 以选中文献为中心推荐 |
| 13 | `DEFAULT_RECOMMENDATION_WEIGHTS` + `validateRecommendationWeights()` | 五项权重（连接 0.30 / 关键词 0.20 / 被引 0.20 / IF 0.15 / Top 0.15） |
| 14 | `AffiliationRecord` / `WorkAffiliation` / `formatCountryLabel()` + `affiliation` 服务 | 机构与国家抓取（并入 03） |
| 15 | `HistoryEntry.actor` / `clientId` / `requestId` / `operationId` | 审计字段（13 使用） |
| 16 | `settings` 服务进入 `ServiceMap` | 各模块读取自身设置 |

`SERVICE_NAMES` 现为 11 个：`identity`、`storage`、`settings`、`abstract`、`affiliation`、`fulltext`、`citations`、`metrics`、`ai`、`notes`、`recommendations`。

## 契约 v1.1.1 增补（批次 1 验收后补齐的 4 条缺口）

| # | 增补 | 解决的模块请求 |
|---|---|---|
| 1 | `AiMaterialPreview.previewId` | 07：预览与发送确认需要可传递的 id，避免模块自造 `AiMaterialPreviewWithId` |
| 2 | `ProviderAttempt.note?` / `ProviderAttempt.skipped?` | 04、06：限流跳过与补充说明无法表达 |
| 3 | `WorkAffiliation.provenance?` | 03：机构结果缺少来源信息 |
| 4 | `StorageService.attachments?: AttachmentStore` / `affiliations?: AffiliationStore` | 02、04：附件暂存/提交/丢弃/按校验和去重；机构手动编辑的持久化 |

说明：第 4 条做成**可选能力**，实现方未提供时调用方必须降级（04 不落库、手动机构仅内存），
这样既补上契约又不破坏已交付的模块实现。

## 契约 v1.1.2 增补（批次 2 验收后）

| # | 增补 | 解决的问题 |
|---|---|---|
| 1 | `StoredNoteSet.variants: (AiNote \| NoteVariant)[]` + `normalizeNoteVariants()` | 契约自相矛盾（同文件定义了 `NoteVariant` 却用 `AiNote[]`）；联合类型保证旧记录可读，新写入必须用变体包装 |
| 2 | `StorageService.extra?: ExtraFieldStore` | `remark:` / `keywords:` 行有归属；按行匹配，禁止整段覆盖 |
| 4 | `NotesService.buildNote(material, ctx, options?)` + `NoteBuildOptions` | `useFulltext` / `previewId` / `force` 有正式位置，默认仍只用摘要 |
| 5 | `AiService.readConfig?()` | 界面显示模型与上下文上限，不含密钥 |
| 6 | `PaperMaterial.authorKeywords?` | 作者关键词随材料传递，不必单独注入 |

落地情况：02 已实现 `extra`（按行替换/追加、`fill` 不覆盖、可撤销）与 `affiliations`；
`attachments` 仍未实现，调用方须降级。

## 契约 v1.1.3 增补（批次 3 验收后，为 12 接线补齐）

| # | 增补 | 解决的问题 |
|---|---|---|
| 1 | `Recommendation.provenance?` | 10/11 无法逐条显示来源时间，只能塞进 `coverageNotes` 文本 |
| 2 | `StorageService.collections?: CollectionQueryStore` | 10 的收藏夹模式与 `in_other_collection` 标注、11 的状态标注缺只读查询 |
| 3 | `StorageService.recommendationState?: RecommendationStateStore` | 推荐状态（不感兴趣/已读/稍后读/已忽略）没有持久化归属 |
| 4 | `StorageService.metrics?: MetricsStore` | 指标只写不读，UI 与 06 无法复用已保存结果 |
| 5 | `AbstractWriteRequest.operationId?/clientId?/actor?` + `HistoryActor` 具名类型 | 审计只能从 `ctx.jobId` 推断，无法逐次声明 |
| 6 | `TagRemovalPlan.libraryIds?` | 多文库环境下"全库"范围不明确 |
| 7 | `RecommendationRequest.weights?` | 权重只能改构造参数，设置页无法按次覆盖 |
| 9 | `writeTags` 注释明确 `pe/` 前缀由 storage 统一拼接 | 避免 09/11 各自拼前缀 |

全部为可选字段或可选能力：未提供时调用方必须降级，因此不破坏已交付的 02/09/10/11。

## 契约 v1.2.0 增补（Agent 接入面，13 使用）

`src/contracts/agent.ts` 定义的是**入站**能力面：外部 Agent 通过本机 HTTP / MCP 调用插件。
它与 `ServiceMap` 方向相反（业务服务被模块消费，Agent 面消费业务服务），因此**不进入 `SERVICE_NAMES`**，
由 12 在启动时单独接线。

| # | 增补 | 用途 |
|---|---|---|
| 1 | `AgentCapabilities` / `AgentToolStatus` | 能力发现；未就绪能力必须列出并标不可用 |
| 2 | `SelectionSnapshot` + `createSelectionSnapshot()` / `isSnapshotExpired()` | 固定选择快照，10 分钟过期，禁止异步处理中重读选择 |
| 3 | `AgentEnrichmentRequest` / `AgentEnrichmentAccepted` | 补缺任务提交；`strategy` 只有 `fill_missing`，Agent 无法请求覆盖 |
| 4 | `AgentJobView` / `AgentJobItemResult` | 任务进度、逐项结果、可重试失败数 |
| 5 | `AuditEvent` / `OperationRecord` | 用户与 Agent 共用同一份记录；请求已受理 ≠ 写入成功 |
| 6 | `AgentActivityQuery` / `AgentPage` / `normalizePageSize()` | 游标分页与脱敏导出 |
| 7 | `AgentPermission` / `checkPermission()` / `DEFAULT_AGENT_PERMISSIONS` | 权限相互独立；默认只 `read` + `fill_missing` |
| 8 | `AgentPairingCode` / `AgentCredentialRef` / `validatePairingPermissions()` | 一次性配对码 + 系统凭据库；首版禁止 `override`/`delete`/`ai_budget`/`revert` |
| 9 | `AgentError` / `AGENT_ERROR_CODES` / `isProtocolCompatible()` | 结构化协议错误，不暴露内部堆栈 |
| 10 | `UiContribution` / `UiMenuItemContribution` / `UiSettingsSectionContribution` | 13 只导出描述符，由 11 渲染、12 注册菜单 |
| 11 | `agentIdempotencyKey()` / `enrichmentRequestFingerprint()` | 幂等键绑定 clientId+instanceId+requestId；同键不同内容判冲突 |
| 12 | `Job.interruption?` + `interruptedByRestart()` | 进程重启导致的中断标 `cancelled`（原因 `process_restart`），不标 failed、不自动续跑 |
| 13 | `isIsoDateTime()`（从 provenance 导出） | 统一拒绝 `2026` 这类只有年份的时间值 |

首版工具：`get_capabilities`、`get_selection`、`search_items`、`get_items`、`get_note`、
`start_enrichment`、`get_job`、`cancel_job`、`retry_failed`、`query_activity`、`get_changes`。
1.4.0 起 `get_keywords` 已移除（AI 关键词索引不再存在）。
`get_abstract`、`get_text_chunks`、`revert_operation` 列为未来工具，`get_capabilities` 必须标为不可用。

## 契约 v1.3.0 增补（只读内容工具）

| # | 增补 | 用途 |
|---|---|---|
| 1 | `AGENT_TOOL_NAMES` 增加 `get_note` / `get_keywords` | 外部 Agent 可**读取**插件已生成的简记与关键词 |
| 2 | `AgentNoteView` / `AgentKeywordView` | 复用 `NoteVariant` 与 `KeywordIndex`，不新造结构 |
| 3 | `AgentContentReader` | 由 12 注入的只读端口（`readNote` / `readKeywords`） |
| 4 | `AgentSurface.getNote()` / `getKeywords()` | 能力面方法，权限要求 `read` |
| 5 | `AGENT_PROTOCOL_VERSION` 1.0.0 → 1.1.0 | 新增方法属于向后兼容的加法 |

这两个工具**不会触发模型调用**：AI 生成使用插件自己的 AI Key（设置 → 论文补全 → AI 供应商），
与 MCP 接入相互独立。外部客户端既不能消耗额度，也无法通过 MCP 拿到密钥。

## 错误分类

见 [errors.ts](errors.ts)。`ProviderError` 含 `code`、脱敏后的 `message`、`retryable`、`skipProviderForJob`、`httpStatus`、`provider`。

| code | 可重试 | 当前批次跳过来源 | 来源 |
| --- | --- | --- | --- |
| `network_timeout` | 是 | 否 | 超时、408、504 |
| `server_error` | 是 | 否 | 5xx |
| `rate_limited` | 否 | 是 | 429（沿用 0.1.6 行为） |
| `access_denied` | 否 | 是 | 401/403 |
| `not_found` | 否 | 否 | 404/410 或来源未收录 |
| `identity_mismatch` | 否 | 否 | DOI 等身份不一致，必须人工复核 |
| `cancelled` | 否 | 否 | 用户取消 |
| `invalid_response` / `unsupported` / `unknown` | 否 | 否 | 数据不可解析、能力不支持、其他 |

## 框架能力（src/core）

| 能力 | 入口 | 说明 |
| --- | --- | --- |
| 服务注册 | `createServiceContainer()` | 只接受 `SERVICE_NAMES`；重复注册与冻结后注册都会报错 |
| 模块生命周期 | `createModuleRegistry()` | 按 `provides`/`requires` 排序；循环依赖、缺依赖、启动失败回滚都有测试 |
| 事件总线 | `createEventBus<AppEvents>()` | 订阅者抛错不影响他人；`emit` 期间新增订阅者不收到本次事件 |
| 任务队列 | `createJobQueue()` | 幂等键去重、并发上限、按来源限速、限流跳过、取消、进度事件 |
| 重试 | `withRetry()` | 只重试超时与 5xx，指数退避有上限；等待期间响应取消 |
| 限速 | `createRateLimiter()` | 最小间隔 + 限流封禁到期自动解除 |
| 日志 | `createLogger()` | 先脱敏再写 sink；字段名保留、值替换；级别过滤、子作用域 |
| Mock | [mocks/](mocks/) | `createMockServices()` 带调用记录；`createMockJobContext()` 固定时钟可取消 |

## 验证方式

```text
npm ci            # 或 npm install
npm run typecheck
npm test          # tsc -p tsconfig.test.json && node --test "dist-test/tests/**/*.test.js"
```

当前结果：`npm test` → 65 tests / 65 pass（Node v24.22.1、TypeScript 7.0.2）。

## Zotero 运行时类型

`types/zotero.d.ts` 只声明本项目用到的成员，依据本机 Zotero 10.0.6（BuildID 20261007）
`E:\Zotero\app\omni.ja` 的实际源码只读核对。未声明的 API 视为未核实，使用前必须重新核对。


1.3.8：StorageService 可选 splitMismatchedPdf，必须用户确认并通过题名/归属重查，原子创建条目和移动 PDF。
