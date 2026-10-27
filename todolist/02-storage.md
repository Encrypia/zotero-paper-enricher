# 02-storage — 身份匹配、持久化与统一写入

## 2026-10-25：0.3.49

- [x] 一条期刊记录承载各体系最新有效年度/学科和更新日期，支持无指标身份登记；同刊匹配及冲突拒绝；原历史/撤销保留。1058/1058 及缓存共享/年度/零值/导入测试通过，见 docs/release/0.3.49.md。

## 2026-10-25 授权增补（0.3.48）

- [x] 正式 affiliation 记录及可选存储实现，手动编辑保护、自动缺口合并、权限/取消/来源校验、统一历史与撤销；跨服务/应用文件存储重启测试通过。contracts 1.3.2，无新增依赖；全量 1053/1053，详见 src/modules/storage/HANDOFF.md。
- [ ] 新版本在真实 Zotero 的机构写入验收（待安装）。

状态：已实现离线部分（身份解析、版本化存储、统一写入、撤销、标签计划、入库/入夹、导入导出与迁移；契约 v1.1.2 的简记变体、extra 行读写、关键词存储已适配）；真实 Zotero 绑定、落盘后端与附件/机构能力待 12 / 契约补充。

## 文件归属

允许修改：src/modules/storage、tests/modules/storage，以及本任务清单和 src/modules/storage/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

01 的 contracts v1。

## To-do

- [x] 实现 DOI 规范化及 DOI/PMID/arXiv/OpenAlex/S2 身份映射；标题匹配必须结合作者年份并记录置信度。
      证据：`src/modules/storage/doi.ts`、`identity.ts`；`tests/modules/storage/identity.test.ts`（DOI 前缀/解码/小写、Extra 解析、仅题名置信度 0.4 ≤ 0.5、题名+作者+年份 0.7）。
- [x] 按 libraryID + itemKey 绑定 Zotero 条目，不使用 itemID 作为跨设备唯一键；期刊以 ISSN/ISSN-L 为优先身份。
      证据：`buildWorkIdentity` 只输出 `{ libraryId, itemKey }`；`issn.ts` 别名表（ISSN→ISSN-L→刊名/别名）；identity 测试断言无 `itemID`。
- [x] 为摘要、指标、引文关系、AI 结果、任务、来源及历史设计独立版本化存储和迁移；不直接改 Zotero 数据库表。
      证据：`backend.ts`（`StoredRecordEnvelope` + 版本）、`migrations.ts`、`jobs.ts`；`migration-jobs.test.ts` 覆盖 0.9.0→1.0.0 与幂等台账。
- [ ] 通过 Zotero API 写摘要与附件；集中执行权限检查、写前重查、仅补缺省值、冲突预览及写入日志。
      摘要与权限/重查/冲突预览/写入日志已完成（`storage.test.ts`）；附件写入因 `StorageService` 契约无对应方法而**未实现**，已写入 HANDOFF「接口变更请求」。
- [x] 定义字段归属：abstract 模块提供候选摘要，storage 写 abstractNote；指标不占用 libraryCatalog/callNumber；AI 简记不覆盖摘要。
      证据：`guards.ts` + `service.ts`；测试断言越界字段抛 `FieldOwnershipError`，简记写入后 `abstractNote` 不变。
- [x] 保存引文方向、来源、分页完成情况和各来源计数；支持同一事实多来源，不相加不同来源被引计数。
      证据：`writeCitationGraph` 按 `强标识|方向` 保存 `edges/coverage/counts`；测试断言 0 与 null 分来源保存且读回一致。
- [x] 支持 JSON 导入导出和迁移；独立本地存储不声称自动随 Zotero 同步，文档明确同步边界。
      证据：`exportJson`/`importJson`/`migrate` 与 `migration-jobs.test.ts`；HANDOFF「存储与同步边界」写明不随 Zotero 同步。
- [x] 实现安全撤销：仅撤销本插件的变更，且当前值仍等于插件写入值；不能覆盖用户后续编辑。
      证据：`undo` 分支（字段/记录/标签/新建条目/收藏夹）；`undo-history.test.ts` 覆盖恢复、用户编辑后 conflict、重复撤销 skipped、只读 denied。
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
      证据：103 个用例覆盖身份冲突、重复幂等键、并发编辑、只读、迁移、撤销冲突、缺失不写 0、越界字段；命令与真实输出见 HANDOFF。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。

## 验收

覆盖身份冲突、重复任务、用户并发编辑、只读文库、迁移与撤销场景；缺失不被写为 0；不污染原字段。

实际覆盖（`tests/modules/storage/`，103 个用例全部通过）：

- 身份冲突：`identity.test.ts`（partial + note、DOI 冲突 0 分）；`storage.test.ts`（来源 DOI 与条目不一致 → `failed(identity_mismatch)`）。
- 重复任务/幂等键：`migration-jobs.test.ts`（accepted → duplicate → conflict → replay）。
- 用户并发编辑：`storage.test.ts`（`conflict` + 冲突预览，未写入）；`undo-history.test.ts`（撤销时 conflict）。
- 只读文库：摘要写入、标签移除、新建条目、撤销均 `denied` 且零写入。
- 迁移：0.9.0 摘要字符串升级为 `StoredAbstract`，重复迁移返回「已是最新版本」。
- 撤销冲突：写入后用户编辑 → `conflict`；重复撤销 → `skipped`。
- 缺失不写 0：`readAbstract` 空值 → `null`；指标 `null` 与 `0`、引文计数 `null` 与 `0` 分别保存并经导入导出保持。
- 不污染原字段：只写 `abstractNote` / `tags`；指标/引文/简记载荷含 `libraryCatalog`/`callNumber`/`abstractNote` 直接抛错；简记写入后摘要不变。

## 交接记录

- 公共契约版本：`src/contracts` v1.1.2（未修改）。
- 实际修改范围：`src/modules/storage/**`（backend/doi/guards/identity/index/issn/jobs/migrations/service/text/zotero/HANDOFF）、`tests/modules/storage/**`（helpers + 6 个测试文件 + 模块内 tsconfig.json）、本任务清单。
- 已执行验证：
  - `npx tsc -p tsconfig.json` → exit 0
  - `npx tsc -p tsconfig.test.json --outDir work/tsc/m02` → exit 0
  - `node --test "work/tsc/m02/tests/modules/storage/*.test.js"` → tests 103 / pass 103 / fail 0 / suites 25
  - `node --test "work/tsc/m02/tests/core/*.test.js"` → tests 76 / pass 75 / fail 1（失败为 01 的 `contracts-v111` 仍断言版本 1.1.1，与本模块无关）
- v1.1.2 适配：`StoredNoteSet.variants` 读取先 `normalizeNoteVariants()`、写入包成 `NoteVariant`；实现可选能力 `extra`（按行匹配，不整段覆盖）与 `keywords`（词库 + 条目索引）；`attachments` / `affiliations` 未提供。
- 说明：并行开发期间兄弟模块（08-notes 测试 helper、10-recommendations 类型）曾出现与本模块无关的编译错误；本模块用 `npx tsc -p tests/modules/storage/tsconfig.json` 独立验证 exit 0，项目级 `tsc`/`tsconfig.test.json` 在本模块最后一次完整验证时也是 exit 0。
- 未解决事项：
  - 附件/机构能力（v1.1.1 AttachmentStore / AffiliationStore）未实现（附件条目保留未勾选）。
  - 真实 Zotero reader/writer 与落盘 backend 由 12 提供。
  - 任务幂等台账尚未接入 `src/core/queue.ts`。
  - `writeMetrics` 无读取接口、`TagRemovalPlan` 多文库范围、逐次审计字段等 6 项接口请求见 `src/modules/storage/HANDOFF.md`。



- [x] 0.3.50：指标快照按成功提交的内部修订失效，失败及非指标写入不影响索引，保留 ISSN 冲突与无变化跳过；专项和全量结果见 docs/release/0.3.50.md。
