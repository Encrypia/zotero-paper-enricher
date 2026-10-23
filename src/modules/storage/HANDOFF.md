# 身份匹配、持久化与统一写入交接

状态：已实现（离线 + 内存后端验证；真实 Zotero 绑定与落盘后端待 12 集成）。

## 导出接口与契约版本

- 契约版本：`src/contracts` v1.1.0（已冻结，本模块未修改任何公共文件）。
- 本模块入口：`src/modules/storage/index.ts`。

| 导出 | 说明 |
| --- | --- |
| `createStorageService(options)` | `StorageService` 实现（唯一 Zotero 写入入口） |
| `createIdentityService(options)` | `IdentityService` 实现（纯本地解析，不联网） |
| `createStorageServices(options)` | 同时创建 `{ storage, identity }`，共享 reader 与期刊别名表 |
| `createFakeZotero(options)` | 内存 Zotero 网关（`ZoteroLibraryReader` + `ZoteroWriter`），支持只读文库、写入记录、模拟用户编辑 |
| `createMemoryStorageBackend(options)` | 内存 `StorageBackend`；可注入 `schemaVersion` 与初始记录 |
| `createJobLedger(backend)` | 任务幂等台账（`accepted` / `duplicate` / `replay` / `conflict`） |
| `createJournalAliasTable(initial)` | ISSN/ISSN-L 与刊名别名表，支持 JSON 导入导出 |
| `normalizeDoi` / `extractDoiCandidates` / `harvestIdentifiers` | DOI（沿用 legacy/0.1.2 规则）与 PMID/arXiv/OpenAlex/S2 的本地规范化与解析 |
| `buildWorkIdentity` / `compareIdentity` / `workIdentityKey` / `strongIdentifierFields` | 条目 → `WorkIdentity`；题名+作者+年份置信度比较；记录键 |
| `normalizeIssn` / `isValidIssn` / `extractIssns` / `parseJournalExtra` | ISSN 规范化、校验位、Extra 解析 |
| `FieldOwnershipError` / `assertNoForbiddenFields` / `assertWritableZoteroField` | 字段归属白名单强制 |
| `STORAGE_SCHEMA_VERSION` / `RECORD_SCHEMA_VERSION` / `LEGACY_SCHEMA_VERSION` | 存储与记录版本 |
| `RECORD_MIGRATIONS` / `upgradeRecordPayload` / `createStorageMigrations` | 记录级与存储级迁移 |
| 类型 | `StorageBackend`、`StoredRecordEnvelope`、`UndoRecord`、`TagSnapshot`、`ZoteroItemRecord`、`ZoteroLibraryReader`、`ZoteroWriter`、`StorageServiceOptions` 等 |

### 注入点（12 集成）

```ts
const { storage, identity } = createStorageServices({
  reader: zoteroGateway,   // 真实实现由 12 提供：条目读取、按标签检索、按标识检索、只读判断、收藏夹列表
  writer: zoteroGateway,   // setField / addTags / replaceTags / removeTag / createItem / addToCollection / removeFromCollection / deleteItem
  backend: persistentBackend, // 落盘实现由 12 提供，接口与 createMemoryStorageBackend 相同
  aliasTable,              // 可选：期刊别名表（可导入 JSON）
  audit: { actor: 'plugin', clientId, requestId },
  defaultLibraryId: null,
  libraryIds: undefined,   // 全库标签操作范围；缺省取 reader.libraryIds()
  tagNamespace: 'pe/',     // 插件写入标签的命名空间；null 关闭限制
});
```

## 已实现语义

| 方法 | 行为与状态 |
| --- | --- |
| `resolveIdentity` | 本地解析 DOI/PMID/arXiv/OpenAlex/S2、期刊（ISSN→ISSN-L→刊名）与题名/作者/年份；标识冲突返回 `partial` + note，不联网 |
| `readAbstract` | 以 Zotero 当前 `abstractNote` 为准；空值/缺失一律 `null`（不写空串或 0）；插件记录只提供来源与版本 |
| `writeAbstract` | 只写 `abstractNote`；写前重查 `expectedCurrentValue`；不一致 → `conflict` + 冲突预览；已有内容且未确认 → `skipped`；确认后可覆盖；<40 字符不写；来源 DOI 与条目不一致 → `failed(identity_mismatch)`；只读文库 → `denied` |
| `writeNote` / `readNotes` | AI 简记只进插件存储（`ai_note`），绝不写 `abstractNote`；相同 `model\|promptVersion\|materialHash` 的相同简记幂等 `skipped` |
| `writeTags` | 只写 `tags`；默认要求 `pe/` 命名空间（可配置关闭）；已存在则 `skipped` |
| `readCitationGraph` / `writeCitationGraph` | 键为 `强标识\|方向`；保留方向、每来源计数、分页覆盖；不同来源计数原样保存、不相加；缺强标识时 `skipped` |
| `writeMetrics` | 键为 `journalKey`；`value: null` 与 `0` 分别保存；载荷含 `libraryCatalog`/`callNumber`/`abstractNote` 直接抛 `FieldOwnershipError` |
| `history` | 按条目 append-only 累积，含 `actor`/`clientId`/`requestId`/`operationId`/`undoToken` |
| `undo` | 仅撤销本插件写入且当前值仍等于写入值；用户后改 → `conflict`；重复撤销 → `skipped`；未知令牌 → `not_found`；只读 → `denied`；支持字段、记录、标签批量、新建条目、加入收藏夹 |
| `planTagRemoval` | 全库扫描（按 `libraryIds`），返回条目数、涉及收藏夹数、前 5 条样本、`includesUserTags`、`requiresTypedConfirmation`、撤销令牌；无命中 → `not_found` |
| `removeTag` | `typedConfirmation !== plan.tag` → `denied` 且不写；任一目标文库只读 → `denied` 且不写；执行前重新读取实际标签，计划后已被移除 → `skipped`；整体可撤销 |
| `addItemFromIdentity` | 必须有强标识（仅题名匹配 → `denied`）；同库同标识 → `already_present` / `linked_existing`（加入收藏夹）；不存在则新建并写 DOI/年份/刊名/ISSN/Extra 标识；收藏夹不存在 → `failed`；只读 → `denied` |
| `addExistingItemToCollection` | 已在该收藏夹 → `already_present`；否则加入并返回 `linked_existing`；跨文库 → `denied`；收藏夹不存在 → `failed` |
| `exportJson` / `importJson` | 导出全部记录 + append-only 历史；导入跳过历史（审计不导入），按 `schemaVersion` 升级载荷；格式无效 → `failed` |
| `migrate` | 从 `0.9.0` 升级到 `1.0.0`（旧摘要字符串 → `StoredAbstract`）；已最新 → `skipped: ['已是最新版本']` |

### 身份与置信度

- 强标识（DOI/PMID/arXiv/OpenAlex/S2）命中时 `matchConfidence = 1`，`matchedBy` 含对应字段。
- 无强标识时：题名+作者+年份 = `0.7`；题名+其一 = `0.55`；仅题名 = `0.4`（≤ `TITLE_ONLY_CONFIDENCE_CEILING` 0.5）；无题名 = `0.1`。因此仅题名/作者年份匹配永远达不到 `AUTO_WRITE_CONFIDENCE`，不得自动写入。
- `compareIdentity`：强标识一致 → 1；强标识不一致 → 冲突（0）；无强标识时题名必须一致，作者/年份可比较时必须一致，得分 0.4/0.6/0.8。
- 跨设备唯一键始终为 `libraryId + itemKey`；从未使用 Zotero `itemID`。

### 存储与同步边界

- 插件存储在 Zotero 数据库之外（独立记录种类与版本），**不随 Zotero 自动同步**；跨设备迁移只能通过 JSON 导出/导入。
- 历史与撤销记录 append-only，撤销只标记 `consumedAt`，不删除历史。
- `provenance` 记录种类由契约保留，当前来源信息随各记录载荷保存。

## 配置与依赖

- 无第三方运行时依赖；仅使用 `src/contracts` 与 `src/core`（取消、错误分类）。
- TypeScript ESM，相对导入带 `.js`，无 `enum`/`namespace`/参数属性。
- 测试：`node:test` + `node:assert/strict`，全部离线，不访问网络、Zotero 或文件系统。
- 不记录密钥；日志经 `ctx.logger`，只输出条目键与冲突说明。

## 验证结果（真实执行）

环境：Windows，`$env:PATH="E:\nodejs;$env:PATH"`，已清空 `HTTP_PROXY`/`HTTPS_PROXY`。

```text
> npx tsc -p tsconfig.json
（exit 0，无输出）

> npx tsc -p tsconfig.test.json --outDir work/tsc/m02
（exit 0，无输出）

> node --test "work/tsc/m02/tests/modules/storage/*.test.js"
tests 86
suites 23
pass 86
fail 0
cancelled 0
skipped 0
duration_ms ≈ 513

> node --test "work/tsc/m02/tests/core/*.test.js"
tests 65
pass 65
fail 0
（回归：未修改 contracts/core，核心测试仍全绿）
```

并行开发期间兄弟模块未编译通过时，曾用模块内配置单独验证（同样 exit 0）：

```text
> npx tsc -p tests/modules/storage/tsconfig.json
（exit 0）
```

### 验收覆盖（测试文件）

| 验收点 | 覆盖用例 |
| --- | --- |
| 身份冲突 | `identity.test.ts`「标识冲突返回 partial」「DOI 不一致判为冲突」；`storage.test.ts`「来源 DOI 与条目不一致按 identity_mismatch 拒绝」「条目标识冲突时拒绝写入」 |
| 重复幂等键 | `migration-jobs.test.ts`「首次接受、未完成去重、内容冲突、完成后重放」；`storage.test.ts`「重复写入相同内容返回 skipped」 |
| 用户并发编辑 | `storage.test.ts`「写前值已变化时返回 conflict」；`undo-history.test.ts`「用户编辑后撤销 conflict」 |
| 只读文库 | `storage.test.ts`「只读文库返回 denied 且不写」；`tags-items.test.ts`「只读文库拒绝移除/新建」；`undo-history.test.ts`「撤销时文库已变只读」 |
| 迁移 | `migration-jobs.test.ts`「0.9.0 摘要升级」「已是最新版本」 |
| 撤销冲突 | `undo-history.test.ts` 全部用例（恢复、conflict、幂等、只读） |
| 缺失不写 0 | `storage.test.ts`「缺失摘要读取为 null」「指标 null 与 0 分别保存」「引文计数 0 与 null」；`migration-jobs.test.ts`「导入保持 null 与 0」 |
| 越界字段被拒 | `storage.test.ts`「摘要字段被配置成其他字段」「指标含 libraryCatalog」「引文图含 callNumber」「简记含 abstractNote」 |
| 标签移除计划 | `tags-items.test.ts`「生成计划」「确认文本不符拒绝」「整体撤销」「计划后已被移除」 |
| 身份入库/入夹 | `tags-items.test.ts` 全部 `addItemFromIdentity` / `addExistingItemToCollection` 用例 |
| 契约不变量 | `storage.test.ts`「成功与失败结果都满足契约不变量」 |

## 已知限制与待集成事项

1. **真实 Zotero 绑定**：`ZoteroLibraryReader` / `ZoteroWriter` 只有 `createFakeZotero` 实现；真实权限（文库只读、群组库）、`itemKey` 生成、标签/收藏夹 API 由 12 实现。写前重查依赖 reader 返回最新字段。
2. **落盘后端**：当前只有 `createMemoryStorageBackend`；12 需要实现同一 `StorageBackend` 的持久化版本，并保证 `putUndo` / `appendHistory` 的 append-only 语义。
3. **附件写入未实现**：`StorageService` 契约没有附件写入方法，04 只返回候选。本模块未写附件，任务清单该条保留未完成。
4. **任务台账未接入队列**：`createJobLedger` 提供幂等语义与记录，但尚未挂到 `src/core/queue.ts`；12 决定由谁在入队前调用。
5. **多文库标签移除**：任一文库只读时整体 `denied`（全有或全无），不做部分移除。
6. **撤销令牌生命周期**：令牌与撤销记录同生命周期（内存后端即进程内）；落盘后端需要定义过期/清理策略（当前实现不删除历史，只标记已消费）。
7. **`writeMetrics` 无读取接口**：契约只有写入，UI 展示已保存指标需要 06 或 12 直接经后端读取（见接口请求）。
8. **审计字段来源**：`actor`/`clientId` 由服务创建时注入，`requestId` 缺省取 `ctx.jobId`，`operationId` 由本模块生成；契约没有按调用传入审计信息的位置。
9. **未联网验证**：本模块不做网络请求，DOI 等解析只验证本地规则，未与真实 Crossref/PubMed 响应核对（按决策 A）。
10. **撤销记录不随导出迁移**：`exportJson` 只导出数据记录与历史，不导出撤销令牌；导入后不能撤销另一设备上的写入（令牌视为本机一次性操作凭据）。
11. **清空字段的写入约定**：`ZoteroWriter.setField(ref, field, null)` 表示清空字段，真实绑定需映射为 Zotero 的空字符串写法。

## 接口变更请求

> 仅记录，未修改 `src/contracts`。以下均不阻塞当前离线实现。

1. `StorageService` 增加 `readMetrics(journalKey, ctx)`（或按 `JournalIdentity` 读取）与 `readMetricsByItem`：当前只能写入，UI/06 无法通过公共服务读取已保存指标。
2. `StorageService` 增加附件写入能力（例如 `attachFulltext(item, candidate, ctx)` 或明确“附件由 04 直接调用 Zotero”）：任务清单要求 storage 写附件，但契约没有对应方法。
3. `AbstractWriteRequest` 增加可选 `operationId` / `clientId` / `actor`：审计目前只能从服务级配置与 `ctx.jobId` 推断，无法逐次声明。
4. `TagRemovalPlan` 增加 `libraryIds: number[]`（或 `scope` 细化为 `library`/`group_library`）：多文库环境下“全库”范围不明确，当前实现用服务配置的 `libraryIds`。
5. `WriteOutcome` 增加 `not_found` 状态，或在契约中明确“条目缺失用 `ProviderResult.not_found` 表达”：当前条目缺失统一走 `ProviderResult.not_found`。
6. `StorageService.writeTags` 的命名空间约定（`pe/`）建议写入契约注释，避免 09/11 自行拼接前缀。


