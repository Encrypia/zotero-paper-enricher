# 09-keywords — 关键词与 AI 检索索引

状态：待开始。此清单是开发任务，不代表功能已实现。

## 文件归属

允许修改：src/modules/keywords、tests/modules/keywords，以及本任务清单和 src/modules/keywords/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

01 契约；02 存储、07 AI；03/04 材料接口。

## To-do

- [x] 定义主题、方法、任务、研究对象、数据集、指标、结论及证据的结构化索引。
  → `KeywordCategory` 七类与 `KeywordIndex` 字段一一对应；每个 `KeywordTerm` 带 `evidenceRefs`。
- [x] 区分作者关键词、机器抽取关键词和模型推断主题；保存原文术语、规范词、语言和来源。
  → `author` / `model` / `extracted` / `alias` 四种来源；`term`（原文）、`normalized`（规范词）、`language`、`source` 全保留。
- [x] 建立同义词归一与人工别名表，避免不同方法仅因名字相近被合并；支持版本更新重建索引。
  → 归一 = NFKC/大小写/空白/外围标点；别名只做显式映射（冲突/自映射/环被拒）；`taxonomyVersion` 变化使旧索引失效。
- [x] 对读者只推荐少量可筛选标签，命名空间与用户标签隔离；写 Zotero 标签需要单独开关并走 storage。
  → `selectReaderTags` 最多 8 个且带 `pe/`；`writeZoteroTags` 默认关闭，只经 `StorageService.writeTags`，从不以空列表清空。
- [x] 提供主题/方法/数据集组合筛选及带证据的检索结果；AI 查询只能通过受控检索接口获取文献。
  → `search()` 是唯一检索入口，命中带 `identity`、`matchedTerms`、`evidenceRefs`、`reason`；无筛选条件返回 `not_requested`。
- [x] 首版使用结构化检索和文本检索；向量检索定义扩展接口，不作为首版硬依赖，也不未经配置上传 embedding 材料。
  → 文本匹配做全半角/大小写归一与命中次数；`requestEmbeddings` 在未配置/未授权时零调用。
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
  → 5 个测试文件、19 个 suite、65 条测试全部通过（命令与结果见 HANDOFF「验证结果」）。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。

## 验收

同义词、中英术语、同名不同义、无证据关键词和用户标签保留有测试；查询结果可追溯至条目和证据。
→ 已覆盖，逐条对应见 `src/modules/keywords/HANDOFF.md` 的「覆盖的验收点」表。

## 交接记录

- 公共契约版本：`1.1.1`（未修改 `src/contracts/**` 与 `src/core/**`）
- 实际修改范围：`src/modules/keywords/**`（新增 11 个 .ts + HANDOFF.md）、`tests/modules/keywords/**`（5 个测试 + helpers）、本任务清单
- 已执行验证：
  - `npx tsc -p tsconfig.json` → 本模块无错误（其他并发模块的既有错误非本模块引入）
  - `npx tsc -p tsconfig.test.json --outDir work/tsc/m09` → 本模块无错误
  - `node --test "work/tsc/m09/tests/modules/keywords/*.test.js"` → tests 65 / pass 65 / fail 0 / suites 19
- 未解决事项：
  - 词库/索引/快照只有内存实现，契约缺少关键词记录读写接口（见 HANDOFF「接口变更请求」1）
  - `PaperMaterial` 不含 `extra`/`tags`，作者关键词需 12 注入来源函数（请求 3）
  - `buildIndex` 无法携带 AI 发送确认，只能复用会话内已生成的 AI 词（请求 4）
  - 条目收藏夹归属无服务可查，需调用方登记（请求 5）
  - 未做真实 Zotero / 真实模型 / 真实文库验证（按协作规则不触碰）


