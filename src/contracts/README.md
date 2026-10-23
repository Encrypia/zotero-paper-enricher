# 公共契约 v1（已冻结）

版本：`1.0.0`，见 [version.ts](version.ts) 的 `CONTRACTS_VERSION`。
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
| `KeywordIndex` | [keywords.ts](keywords.ts) | `KeywordSource` 区分 `author`/`extracted`/`model`/`alias`；写 Zotero 标签默认关闭且带 `pe/` 命名空间 |
| `Recommendation` | [recommendations.ts](recommendations.ts) | 默认模式 `not_in_collection` 指“不在当前收藏夹”；`not_cited_in_draft` 需草稿清单（`canUseDraftMode()`） |
| 存储 | [storage.ts](storage.ts) | `StorageService` 是唯一写入入口；`WriteOutcome.status` 为 `written`/`skipped`/`conflict`/`denied`/`failed`；撤销需 `undoToken` |
| 服务表 | [services.ts](services.ts) | `ServiceMap` 的十个服务名由 `SERVICE_NAMES` 固定，DI 容器拒绝未声明名称 |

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

当前结果：`npm test` → 45 tests / 45 pass（Node v24.22.1、TypeScript 7.0.2）。
