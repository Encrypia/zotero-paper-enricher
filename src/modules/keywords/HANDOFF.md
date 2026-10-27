# 关键词与 AI 检索索引交接

状态：已实现（离线 mock 验证通过；未做真实 Zotero / 真实模型 / 真实文库验证）。

## 导出接口与契约版本

- 契约版本：`1.1.1`（`src/contracts/version.ts`）。本模块**未修改** `src/contracts/**`、`src/core/**`。
- 入口：`src/modules/keywords/index.ts`
- 主工厂：

```ts
createKeywordsService(deps?: KeywordsServiceDeps): KeywordsServiceMethods
```

`KeywordsServiceMethods` 实现契约 `KeywordsService`（`buildIndex` / `search`），并补上界面与集成需要的扩展方法：

| 成员 | 说明 |
| --- | --- |
| `buildIndex(material, ctx)` | 按作者关键词（AI 开启时含会话内已生成的 AI 词）建七类索引；无关键词时 `not_found`，绝不编造 |
| `search(query, collection, ctx)` | 结构化筛选（主题/方法/数据集）+ 文本匹配，命中带条目身份与证据 |
| `collectAuthorKeywords(input)` | 解析 `extra` 的 `keywords:` 行（优先）与条目 tags（排除 `pe/`）；传 `itemKey` 时登记，供 `buildIndex` 使用 |
| `registerCollections(itemKey, collections)` | 登记条目所属收藏夹，检索时用于筛选 |
| `proposeCandidates(request, ctx)` | 只对 `request.items` 生成候选：作者词 + （启用且已确认时）AI 摘要候选 → 归一 → 查词库 → 新词入容器 |
| `pendingProposals()` / `discardPending()` | 待确认候选；关闭界面时丢弃未确认词（同时清空新词容器），但保留 AI 结果 |
| `confirmItem(request, ctx)` | 唯一写入入口：逐项校验来源与证据、每篇上限，写词库/索引，按开关写 `pe/` 标签 |
| `readerTags(terms, limit?)` | 读者可见标签，最多 8 个且全部带 `pe/` |
| `getIndex` / `listIndexes` / `vocabularySnapshot` / `newTerms` | 只读快照 |
| `previewTagRemoval` / `removeTag` / `rollbackTagRemoval` | 全库剔除标签：预览 → 输入标签名 → 快照 → 执行 → 可整体回滚 |
| `getSettings` / `configureSettings` | 上限、容量、开关 |
| `setAliasTable` / `aliasReport` / `setTaxonomyVersion` / `getTaxonomyVersion` | 归一表与失效控制 |
| `embeddingStatus` / `requestEmbeddings` | 向量检索预留；默认不启用，未配置或未授权时不上传任何材料 |

其他导出：`createAliasTable`、`collectAuthorKeywords` / `parseExtraKeywords`、`createMemoryVocabularyStore` /
`resolveCandidateTerm`、`createNewTermCollector`、`createMemoryKeywordIndexStore` / `isIndexStale`、
`selectReaderTags` / `markDefaultSelection` / `enforceKeywordLimit`、`applyTagRemoval` / `tagMatchesEntry` /
`indexContainsTag`、`normalizeTerm` / `detectLanguage` / `countTermMatches` / `isPluginTag`、
`buildKeywordAiRequest` / `parseKeywordAiValue` / `KEYWORDS_SYSTEM_PROMPT` / `KEYWORDS_PROMPT_VERSION` 等。

## 配置与依赖

- 依赖：仅 `src/contracts`。无第三方运行时依赖，不联网、不读写文件、不接触 Zotero。
- 注入（`KeywordsServiceDeps`）：`ai`、`storage`、`embedding`、`vocabulary`、`indexStore`、`aliases`、
  `settings`、`taxonomyVersion`、`authorKeywords(ref)`、`embeddingModel`。
- 设置默认值（`DEFAULT_KEYWORD_SETTINGS`）：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `aiEnabled` | `false` | 未显式启用时不发起任何 AI 请求 |
| `maxKeywordsPerItem` | `10` | 每篇关键词上限；超限整体拒绝，不静默截断 |
| `readerTagCount` | `8` | 读者可见标签数；被强制收敛到契约 `MAX_READER_TAGS` |
| `newTermCapacity` | `20` | 新词容器容量（按词去重计数） |
| `writeZoteroTags` | `false` | 默认不写 Zotero 标签 |
| `maxAliasEntries` | `500` | 超过时 `aliasReport().warnings` 提示改用文件维护 |

- 别名表：由调用方从 prefs 读入（`AliasTableInput`），只接受显式 `alias → canonical`；冲突、自映射、环一律拒绝并给出中文原因。
- 作者关键词来源：`extra` 中的 `keywords:` 行（逐行匹配，兼容 Linter 重排）；没有该行时才退回条目 tags，并排除 `pe/` 前缀。

## 行为说明

- **无统计抽取算法**：作者关键词 → （启用且确认后）AI 从摘要生成候选 → 归一（NFKC/大小写/空白/外围标点 + 显式别名表）
  → 查全库词库 → 未命中的进新词确认清单 → 用户逐项确认后才写入。
- **来源保留**：`author`（作者原词）/ `model`（AI 推断）/ `extracted`（词库精确命中）/ `alias`（词库别名命中）。
  每个 `KeywordTerm` 同时保存原文术语、规范词、语言与来源；`KEYWORD_SOURCE_LABELS` 提供「作者 / AI 推断 / 已有词库」文案。
- **不合并相似名**：归一后字符串完全相同才视为同词；`BERT`、`RoBERTa`、`BERT-based` 各自独立；中英术语并存不自动合并。
  同名不同义时词库条目保留全部类别，候选按来源给出的类别归档，不静默折叠成一个含义。
- **全库全局**：词库与索引跨收藏夹共享；生成只遍历 `request.items`，不会自动跑全库 AI。
- **新词容器**：按归一后的词去重计数；满容量时**在处理下一篇之前**暂停整批（`partial` + `paused`），剩余条目不再触碰。
- **会话暂存**：AI 结果按 `promptVersion + materialHash` 缓存在服务实例内；`discardPending()` 只丢未确认词与容器，不清 AI 结果，因此同会话可复用、重启才丢。
- **AI 降级（K1）**：`aiEnabled=false`、未注入 `ai`、无摘要、缺 `AiConfirmation`、AI 失败时都只用作者关键词，并在结果 `note` 里说明；
  无作者关键词的条目 `buildIndex` 返回 `not_found`。
- **写入**：`buildIndex` 只写插件内部索引（不写条目字段、不写标签、不进词库）；`confirmItem` 是写词库与 Zotero 标签的唯一路径。
  缺证据且来源不是 `model` 的项被拒绝并说明原因；来源不是 `model` 也可显式标注 `model` 后入库。
  每篇超过上限时整条拒绝（`denied`），不写任何关键词。
- **Zotero 标签**：默认关闭；启用后只写用户勾选的术语、加 `pe/` 前缀、最多 8 个；**从不以空列表调用 `writeTags`**（空列表可能被实现理解为清空），因此不会删除用户已有标签。
- **剔除标签**：`previewTagRemoval` 调 `storage.planTagRemoval` 拿到 `TagRemovalPlan`（条目数/收藏夹数/样例/`includesUserTags`），并补充插件侧影响；
  必须输入与 `plan.tag` 完全一致的标签名才执行，否则 `denied` 且不调用 `removeTag`；
  执行前保存词库与索引快照，成功后就地删除词库术语、从所有索引移除该词（索引变空的条目直接移除），可用 `rollbackTagRemoval` 恢复并调 `storage.undo(plan.undoToken)`。
  任务已取消时不发起剔除。
- **检索**：结构化筛选（主题/方法/数据集，可组合，要求同时命中）+ 文本匹配（NFKC/大小写归一，命中次数；
  拉丁字母按词边界匹配，避免 `bert` 命中 `roberta`，CJK 按子串计数）。检索范围限定为索引术语，因此每个命中都能回指证据。
  无任何筛选条件时返回 `not_requested`。
- **归一表版本**：索引写入当前 `taxonomyVersion`；版本变化后旧索引在检索时被跳过并返回 `partial`（说明失效条数），重建后恢复。
- **向量检索**：只保留 `EmbeddingProvider` 接口；`requestEmbeddings` 仅在 provider 已启用且显式 `allowUpload` 时透传，否则 `not_requested` 且零调用。

## 验证结果

环境：Windows、`E:\nodejs`、清空 `HTTP_PROXY` / `HTTPS_PROXY`；Node v24.22.1、TypeScript 7.0.2。
全部使用注入的假 AI / 假 storage / 内存词库，**无真实网络请求、无付费调用、无 Zotero 访问**。

```text
npx tsc -p tsconfig.json
  → 本模块（src/modules/keywords、tests/modules/keywords）无错误。
    仓库其他模块（并发开发中的 src/modules/notes/*、tests/modules/notes/*）仍有错误，非本模块引入。

npx tsc -p tsconfig.test.json --outDir work/tsc/m09
  → 本模块无错误（同样仅其他模块报错，tsc 仍正常产出 work/tsc/m09）。

node --test "work/tsc/m09/tests/modules/keywords/*.test.js"
  → tests 65 / pass 65 / fail 0；suites 19
```

覆盖的验收点：

| 验收点 | 测试 |
| --- | --- |
| 同义词合并只走别名表 | `别名表与同义词合并 › 只有显式别名映射才合并`、`没有别名表时同义的中英术语各自保留` |
| 中英术语并存不自动合并 | 同组两条；`索引保留原文术语、规范词、语言与来源` 断言 zh/en 分别保留 |
| 同名不同义不被合并 | `同名不同义：同一写法在不同类别下保留各自类别`、`不同写法即使含义相同也各自独立`、`名字相近的不同方法不会被合并` |
| 无证据关键词被拒或被标 model | `确认与写入 › 没有证据的关键词被拒绝，模型推断词允许无证据` |
| 用户标签不被删除 | `写 Zotero 标签 › 启用后只写用户勾选的词`、`写入只追加 pe/ 标签，从不以空列表清空标签` |
| 查询可追溯到条目与证据 | `结构化检索 › 主题筛选命中并保留可追溯的条目与证据`（断言 `identity.item`、题名、`evidenceRefs`） |
| taxonomy 版本变化触发失效 | `归一表版本变化使索引失效 › 版本变化后旧索引被跳过并要求重建` |
| AI 关闭降级 | `AI 关闭时只用作者关键词` 三条（不调用 AI、无作者词时 `not_found`） |
| 新词容器满暂停 | `新词容器满时暂停整批 › 容器满后不再处理剩余条目`（`processed=2/total=3`、AI 只调 2 次） |
| 内存暂存复用 | `会话内 AI 结果暂存` 两条（重复生成只请求一次；丢弃未确认词后仍复用） |
| 剔除需输入标签名 | `剔除需要输入标签名二次确认` 四条（含拒绝、执行、storage 未写入、取消） |
| 剔除可整体回滚 | `剔除可整体回滚` 两条（恢复词库/索引并调 `storage.undo`） |
| 每篇上限 | `确认与写入 › 超过每篇上限时整体拒绝`、`每篇上限同时约束默认勾选与直接建索引的条数` |
| 别名表容量提示 | `超过 500 条时提示改用文件维护` |
| 向量检索未启用不上传 | `向量检索扩展接口`、`向量检索未启用时不发请求` 两条 |

## 已知限制与待集成事项

1. **持久化未落地**：词库、索引、新词容器、剔除快照都是进程内内存实现（`VocabularyStore` / `KeywordIndexStore` 可注入替换）。
   契约没有关键词记录读写方法，12 接线前重启即丢；见「接口变更请求」第 1 条。
2. **作者关键词来源需注入**：`PaperMaterial` 不含 `extra`/`tags`，`buildIndex(material, ctx)` 只能读已登记的作者词或 `deps.authorKeywords(ref)`；
   12 必须注入读取 Zotero `extra` 与 tags 的函数，否则只能走 `proposeCandidates` 显式传入。
3. **`buildIndex` 无法单次发起 AI**：契约签名没有 `AiConfirmation`，因此 `buildIndex` 只复用会话内已生成并缓存的 AI 词。
   需要「一次点击完成 AI 生成 + 建索引」时，应由 UI 先 `proposeCandidates` 再 `confirmItem`。
4. **收藏夹归属需外部登记**：契约无「条目属于哪些收藏夹」的查询，`search(collection)` 依赖 `registerCollections` 或候选请求里带的 `collections`；
   未登记时按「不属于任何已知收藏夹」处理（带收藏夹筛选时不会命中）。
5. **检索范围**：文本检索只在索引术语上匹配，不搜题名/摘要；这是为了让每个命中都能回指证据。若 10/11 需要题名检索，应在推荐侧另做。
6. **别名自动登记**：用户确认的别名术语不会自动写入词库别名表（保持「只做显式映射」），如需沉淀请写回 prefs 的别名表。
7. **未验证项**：真实 Zotero 标签写入语义（是否追加、`pe/` 冲突处理）、真实 AI 结构化输出质量、真实文库规模下的检索性能，均未验证（按规则不触碰真实文库与付费请求）。

## 接口变更请求

| # | 诉求 | 影响的调用方 | 建议 |
| --- | --- | --- | --- |
| 1 | `StorageService` 缺少关键词词库/索引的读写（`STORAGE_RECORD_KINDS` 已有 `keyword_index`，但无方法） | 09（持久化）、12（装配） | 增加 `readKeywordIndex(itemRef)` / `writeKeywordIndex(record)`，或提供通用 `readRecord(kind,key)` / `writeRecord(kind,key,payload)`；在此之前本模块只能内存保存 |
| 2 | `KeywordsService` 契约只有 `buildIndex` / `search`，缺少候选生成、确认写入、剔除标签入口 | 11（UI）、12（接线） | 12 先按本模块扩展方法接线；若希望纳入契约，建议由 01 增加 `proposeCandidates` / `confirmItem` / `previewTagRemoval` / `removeTag` |
| 3 | `PaperMaterial` 不含 `extra` / `tags`，作者关键词无法从材料取得 | 09、12 | 在 `PaperMaterial` 增加可选 `extra`/`tags`，或提供 `ItemMetadataService.readKeywordFields(ref)` |
| 4 | `KeywordsService.buildIndex(material, ctx)` 无法携带 AI 发送确认 | 09、11 | 若需单次完成 AI 生成，请为 `buildIndex` 增加可选 `AiConfirmation`（或由 01 提供批量任务入口） |
| 5 | 无「条目所属收藏夹」查询能力 | 09（按收藏夹检索）、10（推荐） | 增加 `CollectionService.memberships(itemRef)` 或让 `StorageService` 暴露条目收藏夹 |

以上均只写入本文件，未改动 `src/contracts/**`。



## 2026-10-26：0.3.61

关键词请求包含论文标题和所选材料；摘要/全文证据 ID 按实际材料传递，KEYWORDS_PROMPT_VERSION=v3。仍限制每篇最多 10 个，UI 显示数量、展开显示内容。实际 AI 调用未执行。

验证：全量 1091/1091，追加期刊专项 10/10；原生窗口 PDF 抽取和 AI 生成均 0。依赖无新增，详情见 docs/release/0.3.61-validation.md。未提交或推送。
